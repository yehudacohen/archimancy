#!/usr/bin/env node
// Regenerates the machine-derived parts of references/public-surface-map.json from the recorded contract
// inventory and package sources: counts, digests, entrypoint/symbol lists, stale removals. Existing routing
// decisions are preserved. A new package, entrypoint, symbol or nested declaration is routed by the tables below
// (a guide topic, or an exclusion with a reason from the map's topic list); anything the tables do not route is
// listed and the run fails, so a new public name always gets an explicit, reviewable decision.
//
//   node update-public-surface-map.mjs            # dry run: print what would change
//   node update-public-surface-map.mjs --write    # rewrite the map, then run check-public-surface.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actualEntrypoints, checkCoverage, declarationShapes, digest, rootExportShape } from './check-public-surface.mjs';

const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mapPath = resolve(skillRoot, 'references/public-surface-map.json');
const i = process.argv.indexOf('--repo');
const repo = i < 0 ? resolve(skillRoot, '../../../..') : resolve(process.argv[i + 1]);
const write = process.argv.includes('--write');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const inventory = readJson(resolve(repo, 'docs/v0.9-public-contract.json'));
const map = readJson(mapPath);

// Routing for names under the umbrella and nested sources, first match wins. Family-first, so every member of a
// family lands on the guidance that owns it; types and runtime seams of the family are excluded, not covered.
const nameRoutes = [
  // Workflow continuation: the options a workflow passes when it continues as a new run belong with its context.
  [/^ApplicationWorkflowContinueAsNewOptions$/, 'execution'],
  [/ConformanceReport|run\w*Conformance|checkApplicationFeedSourceConformance/, 'excluded-tests'],
  // Engine capability availability: the typed retryable refusal is a failure; readiness records are runtime plumbing.
  [/^(ApplicationCapabilityUnavailableError|isApplicationCapabilityUnavailableError)$/, 'failures'],
  // Event-log refusal: the typed permanent refusal a publisher reports and the record a command keeps of it.
  [/^(ApplicationEventLogRefusalError|isApplicationEventLogRefusal|ApplicationEventLogRefusal)$/, 'failures'],
  [/^(ApplicationCapabilityReadiness|ApplicationEngineCapability|beginApplicationEventLoopWork|runApplicationEventLoopWork)$/, 'excluded-runtime'],
  // Compile-output document names the deploy reads; not authored.
  [/^applicationOperationAuthorityManifestArtifactFileName$/, 'excluded-runtime'],
  // Internal workflow/query binding scope helpers shared across authoring and runtime modules; not authored.
  [/^(recordApplicationWorkflowBindingScope|applicationWorkflowBindingBelongsToScope)$/, 'excluded-runtime'],
  // The native model method list the compiler and the generated handles share; authored code calls the methods.
  [/^(ApplicationNativeModel(Read)?Method|applicationNativeModel(Read|Write)?Methods|isApplicationNativeModelMethod)$/, 'excluded-runtime'],
  // Authority decision plumbing the runtime evaluates; authored scopes use the operation handles.
  [/^ApplicationPriorRevisionAuthority$/, 'excluded-runtime'],
  // Satellites: assembly of one graph with an embedded store. Runtime plumbing is excluded.
  [/^(ApplicationSatellite(Runtime|Handler|Untyped|Hub\w*|Node|Enrollments\w*|Error|EventProducerConflict|GrantError|SourceError|Handle|MeReader)|applicationSatellite(Runtime|Handle|MeReader|SourceOf|MirrorDeclarer)|isApplicationSatellite\w*|bindApplicationSatelliteEnrollments)$/, 'excluded-runtime'],
  [/^(ApplicationSatelliteBroker(Exposure|TlsSecret)Contract)$/, 'assembly'],
  [/^(ApplicationSatellite|applicationSatellite|declareApplicationSatellite|includeApplicationSatellite|satellite|satelliteModule)/, 'assembly'],
  // Approvals and operation authority.
  [/Approval/, 'authority'],
  [/Webhook/, 'authority'],
  [/AnonymousIntake|CommandPrincipal|FrameworkActorAuthenticationMethodPrefix|IdentityHttpContext|GatewayUsesIdentityProvider|McpRate/, 'authority'],
  [/^(ApplicationPublicRoutesContract|normalizeApplicationPublic\w+|resolveApplicationPublicQuerySlug|opaqueApplicationQuerySlug|applicationPublicPagePaths|applicationAccountPagesPath|isApplicationInternalOnlyPath)$/, 'gateways'],
  // Actors, events, streams, feeds, schedules.
  [/^(ApplicationActorOutbox|isApplicationActorOutbox)/, 'actors'],
  [/DeadLetter|EventOutboxRefusal|ApplicationStreamInternalConsumer/, 'excluded-runtime'],
  [/^(ApplicationFeed(ShapeError|ItemConflictError))$/, 'failures'],
  [/^(feed|ApplicationFeed(Definition|Options|Handle|Context|Source|ShapeRule|Page|PageContext|PageOptions|Resync(Options|Page|Request)))$/, 'execution'],
  [/Feed/, 'excluded-runtime'],
  [/^ApplicationScheduleRefusal$/, 'failures'],
  [/^(ApplicationSchedule(Authority(Policy)?|Context)|ApplicationDynamicScheduleOptions|ApplicationFixedSchedule\w+)$/, 'execution'],
  [/^ApplicationSchedule/, 'excluded-runtime'],
  [/PayloadTooLargeError/, 'failures'],
  [/EventPayload|EventMaxPayload|EVENT_MAX_PAYLOAD|ContextualEvent|ContextualStream/, 'reactive'],
  // Models, queries, search.
  [/^(readApplicationModelOperationReceipt|applicationModelOperation(Receipt|RequestDigest))$/, 'excluded-runtime'],
  [/^(ApplicationModel|applicationModel|DrizzleApplicationModel|ApplicationRelational|ApplicationCommandOptions|assertNativeModel|bindApplicationModelCommand)/, 'models'],
  [/ApplicationSearchQueryRuntime/, 'excluded-runtime'],
  [/^ApplicationSearch/, 'queries'],
  [/^ApplicationQuerySubscriptionOptions$/, 'excluded-contract'],
  [/^(ApplicationReadOnlyObject(Operation|StoreBinding|StoreContract|StoreHandle|Stores)|normalizeApplicationReadOnlyObjectStores)$/, 'queries'],
  [/QueryBudgetExceeded|DatabaseRefus/, 'failures'],
  [/QueryLog|formatApplicationQueryErrorForLog/, 'telemetry'],
  [/^applicationRequestErrorBody$/, 'failures'],
  // Storage, lakehouse, Iceberg, CDN.
  [/^(ApplicationObject(Compression|RetentionPolicy|Publication\w*)|ApplicationVerifiedObjectRead|applicationObjectPublicationCdnPath|invalidateApplicationObjectPublication|normalizeApplicationObjectPublicationPath)$/, 'storage'],
  [/Lakehouse(Array|Dataset|Delete|Distinct|Field|Membership|Purge|Row|Expression)|(append|deduplicate|delete|purge)ApplicationLakehouse/, 'storage'],
  [/Iceberg|S3TablesIceberg|awsS3Tables/, 'excluded-provider'],
  [/^(Cdn|Network)$/, 'supporting'],
  [/^ApplicationNetwork(Options|Handle)$/, 'supporting'],
  [/Cdn(Provider\w*)$|ApplicationAwsCloudFront|ApplicationLocalCdnProvider|ApplicationGatewayHttpExposureProvider|ApplicationLanHttpExposureProvider|ApplicationPgliteTransactionalDatabaseProvider|ApplicationRivet\w+(Provider|Options)|ApplicationPodScheduling|ApplicationAutoscalingSpec|HorizontalPodAutoscaler(Behavior|ScalingRules|SelectPolicy)|ApplicationQualifiedLakehouseQueryProviderToken|DisabledProvider|is(RivetWorkflowEngine|ApplicationWorkflowEngine|GatewayHttpExposure|LanHttpExposure|ProviderOwnedPostgres|PgliteTransactionalDatabase)Provider/, 'excluded-provider'],
  [/Cdn/, 'excluded-runtime'],
  [/Network|AwsSigV4|signAwsSigV4|createDefaultAwsSigV4/, 'excluded-runtime'],
  [/ProviderOperation|ProviderPrivateRuntime|RuntimeSecretReader|CredentialStore|CredentialReference|CredentialUnavailable|assertApplicationCredentialReference|ApplicationProviderOperation/, 'excluded-provider'],
  // Assembly, profiles, layout, graph shape.
  [/^(ApplicationImplementationDisplay|applicationIncludedModuleNames|ApplicationProfileLayout|ApplicationAssemblyProfileDefaultsInput|resolveApplicationDatabaseBindingAccess|applicationTransactionalDatabaseNodeId|sameApplicationTransactionalDatabase|bindApplicationIdentityProviderDatabaseDependency|ApplicationIdentityProvider\w*|ApplicationCallSite\w*)$/, 'assembly'],
  [/^(applicationCallSite|isApplicationCallSite)/, 'excluded-runtime'],
  [/^(operatorAuditAnnotations|unsupportedOperatorRuntimeConcurrency)$/, 'reconcile'],
  [/^(schedule|createApplicationSchedule|registerFixedApplicationSchedule|hydrateApplicationScheduleHandle|parseApplicationScheduleDuration)$/, 'execution'],
  [/Schedule/, 'excluded-runtime'],
  [/^applicationSignal(Decision|IdentityOf)$/, 'execution'],
  [/ApplicationActor(State|Staged|Due|Committed|Turn|Admission|Lease)|executeApplicationActorTurn|applicationActorAlarm(Id|OperationId)/, 'excluded-runtime'],
  [/^(registerApplicationSearchIndexAuthority|applyApplicationSearchAuthority)$/, 'queries'],
  [/^ApplicationEventProducerEvents$/, 'reactive'],
  [/^ApplicationConfigEnvironmentUrlFactory$/, 'supporting'],
  [/^(AIBackendCredential|ApplicationAIBackend\w+|AnthropicWorkloadIdentityFederationOptions|applicationAIInferenceUnavailable)$/, 'ai'],
  [/^(ApplicationDisabledObservabilityProvider|deterministicIdentityHttpSource)$/, 'excluded-provider'],
  [/^(applicationQueryWireIdentifier|defaultApplicationBrowserBaseUrl|reactiveDatabaseRuntimeFromModelRuntime)$/, 'excluded-runtime'],
  // Generic runtime helpers with no authoring decision.
  [/HttpEffect|BoundedResponseText|canonicalHttpsUri|sha256BytesDigest|Deferred|deferred|applicationBookkeeping|applicationPublicStream|archimancyPolars/, 'excluded-runtime'],
];

// Entrypoints new to the map: [topic, optional per-symbol routing]. byName routes each symbol with nameRoutes.
const entrypointRoutes = {
  '@archimancy/core:./runtime-allowed-globals': 'excluded-runtime',
  '@archimancy/archimancy:./cdn-runtime': 'excluded-runtime',
  '@archimancy/archimancy:./deployment': 'excluded-deployment',
  '@archimancy/archimancy:./deployment-emission': 'excluded-deployment',
  '@archimancy/archimancy:./event-log-refusal': 'excluded-provider',
  '@archimancy/archimancy:./outbox-refusal': 'excluded-provider',
  '@archimancy/archimancy:./event-log-transports': 'excluded-provider',
  '@archimancy/archimancy:./event-loop-health-probe': 'excluded-runtime',
  '@archimancy/archimancy:./feed-runtime': 'excluded-runtime',
  '@archimancy/archimancy:./http-effect-runtime': 'excluded-runtime',
  '@archimancy/archimancy:./lakehouse-iceberg-runtime': 'excluded-provider',
  '@archimancy/archimancy:./schedule': { topic: 'execution', byName: true },
  '@archimancy/approvals:./gate': 'authority',
  '@archimancy/billing:./revenue': 'ai',
  '@archimancy/browser:.': 'actors',
  '@archimancy/browser-process:.': 'excluded-provider',
  '@archimancy/client:./analytics': 'telemetry',
  '@archimancy/code-agent:./testing': 'excluded-tests',
  '@archimancy/compiler:./satellites': 'excluded-deployment',
  '@archimancy/core:./approval': 'authority',
  '@archimancy/core:./kubernetes-schema': 'excluded-deployment',
  '@archimancy/core:./layout': 'assembly',
  '@archimancy/definitions:.': 'assembly',
  '@archimancy/definitions:./neutrality': 'excluded-contract',
  '@archimancy/deployment-compiler:./manifest-linker': 'excluded-deployment',
  '@archimancy/deployment-compiler:./providers/job-runtime-kubernetes': 'excluded-deployment',
  '@archimancy/mcp:./agent-interface': 'authority',
  '@archimancy/ml:./decision-model': 'ai',
  '@archimancy/notifications:./request-runtime': 'excluded-runtime',
  '@archimancy/operations:./audit-schema': 'authority',
  '@archimancy/react:./analytics': 'telemetry',
  '@archimancy/react:./analytics-rum': 'telemetry',
  '@archimancy/runtime:./network-address': 'excluded-runtime',
  '@archimancy/runtime:./network-egress': 'excluded-runtime',
  '@archimancy/runtime:./pq-tunnel': 'excluded-runtime',
  '@archimancy/runtime:./process-actor-runtime': 'excluded-runtime',
  '@archimancy/runtime:./process-actor-runtime-conformance': 'excluded-tests',
  '@archimancy/runtime:./process-actor-runtime-local': 'excluded-runtime',
  '@archimancy/runtime-agent-substrate:.': 'excluded-provider',
  '@archimancy/runtime-aws:./cdn': 'excluded-runtime',
  '@archimancy/runtime-aws:./ses-inbox': 'excluded-runtime',
  '@archimancy/runtime-duckdb:./iceberg': 'excluded-runtime',
  '@archimancy/runtime-kubernetes:./schedule': 'excluded-runtime',
  '@archimancy/runtime-otel:./analytics-rum': 'excluded-runtime',
  '@archimancy/runtime-rivet': 'excluded-runtime',
  '@archimancy/runtime-satellite': 'excluded-runtime',
  '@archimancy/runtime-satellite:./testing': 'excluded-tests',
  '@archimancy/tanstack-start:./analytics': 'telemetry',
  '@archimancy/testing:./actor-runtime': 'excluded-tests',
  '@archimancy/testing:./credential-store': 'excluded-tests',
  '@archimancy/testing:./schedule-runtime': 'excluded-tests',
  '@archimancy/usage:./analytics': 'telemetry',
  '@archimancy/usage:./analytics-query-runtime': 'excluded-runtime',
  '@archimancy/usage:./analytics-schema': 'telemetry',
  '@archimancy/webhook-schemes:.': 'authority',
  '@archimancy/webhook-schemes:./conformance': 'excluded-tests',
  '@archimancy/webhook-schemes:./hmac-signature': 'authority',
};
const entrypointRoute = (pkg, entry) => entrypointRoutes[`${pkg}:${entry}`] ?? entrypointRoutes[pkg];

const unrouted = [];
const added = new Map();
const note = topic => added.set(topic, (added.get(topic) ?? 0) + 1);
function routeName(name, context) {
  for (const [pattern, topic] of nameRoutes) if (pattern.test(name)) { note(topic); return topic; }
  unrouted.push(`${context}:${name}`);
  return undefined;
}

const next = structuredClone(map);

// Packages and entrypoints.
const oldPackages = new Map(map.packages.map(p => [p.name, p]));
next.packages = inventory.packages.map(p => {
  const before = oldPackages.get(p.name);
  const oldEntries = new Map((before?.entrypoints ?? []).map(e => [e.name, e]));
  const manifest = readJson(resolve(repo, p.directory, 'package.json'));
  const supplements = (map.manifestSupplements ?? []).filter(e => e.package === p.name);
  const entrypoints = [...p.entrypoints, ...supplements].map(e => {
    const old = oldEntries.get(e.name);
    const route = old ? undefined : entrypointRoute(p.name, e.name);
    const topic = old?.topic ?? (typeof route === 'string' ? route : route?.topic);
    if (!topic) unrouted.push(`${p.name}:${e.name} (entrypoint)`);
    if (!old && topic) note(topic);
    const symbolTopics = old?.symbolTopics ? Object.fromEntries(Object.entries(old.symbolTopics).filter(([s]) => e.symbols.includes(s))) : {};
    if (route?.byName) for (const s of e.symbols) { const t = routeName(s, `${p.name}:${e.name}`); if (t && t !== topic) symbolTopics[s] = t; }
    const item = { name: e.name, source: e.source, count: e.symbols.length, digest: digest(e.symbols), topic };
    if (Object.keys(symbolTopics).length) item.symbolTopics = symbolTopics;
    return item;
  });
  const commands = Object.keys(typeof manifest.bin === 'object' ? manifest.bin : {});
  if (typeof manifest.bin === 'string') commands.push(p.name);
  const oldCommands = new Map((before?.commands ?? []).map(c => [c.name, c]));
  return {
    name: p.name,
    exportMapDigest: digest({ exports: manifest.exports ?? {}, bin: manifest.bin ?? null }),
    entrypoints,
    commands: commands.map(name => oldCommands.get(name) ?? (unrouted.push(`${p.name}:bin:${name}`), { name })),
  };
});

// Umbrella symbols, explicit values, export syntax.
const root = inventory.packages.find(p => p.name === '@archimancy/archimancy').entrypoints.find(e => e.name === '.').symbols;
const regroup = (groups, names, route) => {
  const current = new Set(groups.flatMap(g => g.names));
  const wanted = new Set(names);
  const byTopic = new Map(groups.map(g => [g.topic, g.names.filter(n => wanted.has(n))]));
  for (const name of [...wanted].sort()) {
    if (current.has(name)) continue;
    const topic = route(name);
    if (topic) byTopic.set(topic, [...(byTopic.get(topic) ?? []), name]);
  }
  return [...byTopic].filter(([, ns]) => ns.length).map(([topic, ns]) => ({ topic, names: ns }));
};
next.rootSymbols = regroup(map.rootSymbols, root, name => routeName(name, 'umbrella'));
const shapes = rootExportShape(repo);
next.rootExportDigest = digest(shapes);
const valueNames = [...new Set(shapes.flatMap(e => e.names?.filter(n => !n.typeOnly).map(n => n.name) ?? []))].sort();
const symbolTopic = new Map(next.rootSymbols.flatMap(g => g.names.map(n => [n, g.topic])));
// An explicit value keeps its umbrella symbol's route, so one name never has two decisions.
next.rootValues = regroup(map.rootValues, valueNames, name => symbolTopic.get(name) ?? routeName(name, 'umbrella value'));

// Nested authoring declarations: keep the route, refresh the fingerprint, route new, drop stale.
next.nestedSources = map.nestedSources.map(f => {
  const declarations = declarationShapes(repo, f.file);
  const groups = new Map();
  for (const d of declarations) {
    const key = `${d.kind}:${d.name}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const old = new Map(f.declarations.map(d => [`${d.kind}:${d.name}`, d]));
  const kept = f.declarations.filter(d => groups.has(`${d.kind}:${d.name}`));
  const fresh = [...groups.keys()].filter(key => !old.has(key));
  const byTopic = new Map();
  for (const d of kept) byTopic.set(d.topic, (byTopic.get(d.topic) ?? 0) + 1);
  const modal = [...byTopic].sort((a, b) => b[1] - a[1])[0]?.[0];
  const routed = fresh.map(key => {
    const [kind, ...rest] = key.split(':');
    const name = rest.join(':');
    return { kind, name, topic: symbolTopic.get(name) ?? routeName(name, f.file) ?? modal };
  });
  return {
    ...f,
    declarations: [...kept, ...routed].map(d => ({ ...d, digest: digest(groups.get(`${d.kind}:${d.name}`).map(x => x.shape)) })),
  };
});

if (unrouted.length) {
  console.error(`Unrouted new public surface (${unrouted.length}); add a route to ${dirname(fileURLToPath(import.meta.url))}/update-public-surface-map.mjs:`);
  for (const u of unrouted) console.error(`  ${u}`);
  process.exit(1);
}
console.log(`Routed new names per topic: ${JSON.stringify(Object.fromEntries([...added].sort((a, b) => b[1] - a[1])))}`);
if (!write) { console.log('Dry run: pass --write to rewrite the map.'); process.exit(0); }
writeFileSync(mapPath, `${JSON.stringify(next, null, 2)}\n`);
// The package table in the companion reference is derived from the same data.
const docPath = resolve(skillRoot, 'references/public-surface-map.md');
const rows = next.packages.map(p => {
  const topics = new Set();
  for (const e of p.entrypoints) {
    if (p.name === '@archimancy/archimancy' && e.name === '.') for (const g of next.rootSymbols) topics.add(g.topic);
    else topics.add(e.topic);
    for (const t of Object.values(e.symbolTopics ?? {})) topics.add(t);
  }
  for (const c of p.commands) topics.add(c.topic);
  return `| \`${p.name}\` | ${p.entrypoints.length} | ${[...topics].map(t => `\`${t}\``).join(', ')} |`;
});
const doc = readFileSync(docPath, 'utf8');
const start = doc.indexOf('| Package | Entrypoints | Routes/exclusions |');
const end = doc.indexOf('\n\n', start);
writeFileSync(docPath, `${doc.slice(0, start)}| Package | Entrypoints | Routes/exclusions |\n| --- | ---: | --- |\n${rows.join('\n')}${doc.slice(end)}`);
const report = checkCoverage(repo, readJson(mapPath));
console.log(JSON.stringify(report.counts));
if (report.errors.length) { console.error(report.errors.slice(0, 40).join('\n')); process.exit(1); }
