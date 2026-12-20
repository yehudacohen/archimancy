# Construct selection and source navigation

Use this guide only for the constructs in the task. The paths below identify maintained repository sources, not files promised inside every package. Resolve their equivalents in source matching the consumer artifact; do not assume the latest checkout is compatible. Installed `.d.ts` exports establish available signatures, while focused tests and observed generated/runtime behavior establish guarantees.

This covers semantic application-authoring families, not every exported type, compatibility constructor or generated-runtime helper. Start with the choice below, then read the relevant section. A package name or RFP is navigation, not evidence that the installed provider supports a guarantee.

Navigation: [actors](#actors-and-realtime) · [execution](#functions-workflows-and-events) · [models](#models-and-native-database-operations) · [reconciliation](#managed-models-and-kubernetes-operators) · [reactive data](#queries-views-indexes-streams-and-finite-batches) · [storage](#object-storage-analytics-and-lakehouse) · [HTTP/authority/MCP](#http-identity-authority-and-mcp) · [AI/components](#ai-ml-and-maintained-components) · [assembly](#application-assembly-and-providers) · [composition/deployment grouping](system-boundaries.md) · [browser](#browser-integration-and-starts) · [testing](#journeys-and-testing).

## Selection map

| Need | Prefer | Do not confuse with |
| --- | --- | --- |
| Immediate computation | Ordinary function | Durability merely because it is async |
| Authoritative state and admitted mutation | Conventional model CRUD; ordinary named domain function with `Model.edit` when needed | Custom model-command registrar, cache, search document or workflow history |
| Idempotent domain operation with typed rejections and a retained receipt | `Model.operation(name, { input, record, rejections, fence }, handler)` | Hand-written request digests, generation fences, principal/time stamps, receipt rows, receipt validators or journals |
| Keyed state with serialized concurrent access | `application.actor(...)` | Generic service singleton or workflow per request |
| Finite work retryable as a whole attempt | `application.job(...)` | Infrastructure `application.workload.job(...)` |
| Resume between steps, sleep or wait | `application.workflow(...)` | Ordinary background function |
| Time-based occurrence admission | `schedule(...)` / supported handle scheduling | Durable orchestration or process timers |
| Typed authorized human/system decision | Workflow signal and issuance | An unscoped correlated event |
| Compensate independently committed effects | `application.transaction.saga(...)` | Distributed ACID |
| Continuously converge desired/observed state | `Model.on.reconcile(...)` | One reaction to a committed fact |
| Continuing effectful delivery | Stream `.onEvent(...)` / `.onBatch(...)` | Pure rebuildable projection |
| Consume an external change feed | `feed(id, { item, key, poll, resync, handle })` | A schedule plus hand-kept cursor and dedupe tables |
| Current bounded answer | Callable query | Materialization just to avoid a join |
| Finite ordered, resumable processing | Query `.onBatch(...)` | Unbounded stream batch or manual page loop |
| Derived/live/searchable answer | View, projection, subscription or search index | Canonical state or interchangeable consistency |

Choose the least machinery whose failure semantics satisfy the product. Source overview: `docs-site/src/content/docs/building-blocks/choose.mdx`.

## Actors and realtime

Use an actor for an addressable long-lived state owner such as a room or per-account coordinator. Prefer a model operation for ordinary row mutation, a workflow for resumable orchestration and a stream processor for event delivery. An actor does not automatically replace those boundaries.

**Actual spelling:** `application.actor(id, { key, state, protocol })` declares the actor. The root-exported `actor` is a protocol-helper object, **not** a standalone callable `actor(...)`. Its members are `actor.command`, `.message`, `.alarm`, `.connection`, `.connectionMessage`, `.disconnection` and `.broadcast`. `actorState(...)` declares a persisted state version and forward migrations.

This shape follows the maintained actor regression; it is not a complete provider/authority configuration:

```ts
import { actor, app, type } from '@archimancy/archimancy';

const application = app('rooms');
const Room = application.actor('room.v1', {
  key: type('string'),
  state: type({ title: 'string' }),
  protocol: {
    rename: actor.command({
      input: type({ title: 'string' }),
      output: type({ title: 'string' }),
    }),
    observed: actor.message(type({ at: 'string' })),
  },
});
Room.on.initialize(() => ({ title: 'Untitled' }));
Room.on.rename(async (turn, input) => {
  await turn.setState({ title: input.title });
  return { title: input.title };
});
Room.on.observed(async () => {});
// At an admitted call site with the selected ActorRuntime:
// await Room.rename('room-1', { title: 'Planning' }, { idempotencyKey: 'rename-1' });
// await Room.observed.send('room-1', { at: timestamp });
```

- Handler order is `(turn, input)`, or `(turn, connection, input)` for connection-related members—not the ordinary `(input, context)` convention. Register with `.on.<member>`.
- Commands return typed results. Message `.send(...)` returns an admission receipt, not completed business execution. Alarms use `.alarms.<member>.schedule(...)`; turn-owned alarm changes are staged with actor state.
- `.reference(key)` / `.hydrate(reference)` preserve typed addresses, not authorization grants. Commands, sends, connections and alarm scheduling have operation authority facets.
- Verify per-key serialization across awaits, call-cycle/reentrancy behavior, stale-turn fencing, idempotency conflicts, state migrations and restart recovery in the selected `ActorRuntime`. One serialized actor turn is not a transaction across actors, models and external systems.
- Do not hold a serialized turn open for a multi-hour human approval; persist the relevant state and coordinate the wait through a workflow/signal, then admit the resulting actor command against current product policy.
- The selected `ActorRuntime` decides hosting: `ActorRuntime.local(...)`, `ActorRuntime.celld({ cluster, registry, operator })` on Kubernetes, or `ActorRuntime.rivet({ endpoint })` for an externally owned Rivet deployment (HTTPS only, external lifecycle). They share the declaration; serialization, alarm precision, migration and recovery are each runtime's own guarantees, so verify the one in the profile.
- Realtime connections/broadcasts are a separate protocol. In maintained source, `connectionMessage` is ephemeral and cannot mutate durable state; connect/disconnect turns can. Do not infer durable broadcast delivery, presence recovery or disconnect timing without checking provider behavior and leases.

Sources: `packages/archimancy/src/application-actors.ts`, `packages/archimancy/src/application-actor-authority-runtime.ts`, and `packages/archimancy/src/application-actor-local-runtime.ts`. Evidence: `packages/archimancy/test/application-actors.vertical.test.ts`, `packages/client/test/actors.vertical.test.ts`, and `packages/compiler/test/application-actor-providers.vertical.test.ts`. Source/client/compiler tests do not alone qualify a deployed provider.

## Functions, workflows and events

| Need | Prefer | Boundary to verify |
| --- | --- | --- |
| Compute or call an ordinary service once | Ordinary function/callback | No implied replay or restart recovery |
| Respond after a committed model change | Model lifecycle handler | Post-commit delivery may repeat; not part of original transaction |
| Validate or stage work before a model commit | Supported operation/before-commit hook | Which work is transactional/staged; no escaped effects |
| Coordinate retryable work, durable waits or signals | `workflow(...)` | Managed closure capture, stable identities, authority, code/replay compatibility |
| Compensate multiple committed effects | Existing saga/workflow mechanism if supported | Not cross-provider ACID; unknown outcomes stay unknown |

Start at `docs/workflows.md`, `docs/commands.md` and `packages/archimancy/src/dsl.ts`. Follow exported handles into their owning compiler/runtime only when the task requires it. `examples/chirp-start/src/automation/workflow.ts` demonstrates both optionless and configured callback workflows in maintained source; verify its signatures against the installed cohort before copying.

Named helper extraction should not silently change dependency capture. If inline and named callbacks compile differently, reproduce that difference and inspect the supported capture diagnostics; don't duplicate all helper logic inline as a permanent fix.

### Jobs, schedules, signals and Sagas

**Jobs:** `application.job(versionedId, contract, options, handler)` declares finite durable work with typed input/output and optional progress/error contracts. Direct invocation waits for a result; `.start(...)` returns a run handle. Inspect actual result, observation, cancellation and retention methods. Retrying restarts an attempt, so partially completed effects must be retry-safe. Caller observation timeout is not automatic run cancellation. Check `JobRuntime`, result-store authority, leases/fencing and progress/result retention; a process-local implementation is not necessarily restart-durable. `application.workload.job/cronJob` declare infrastructure workloads, not this execution contract.

**Workflow context:** direct captured application calls are the callback-first goal, but inspect declarations before recommending `context.step`, `context.invoke` or another task registrar. A proposed sketch is not an implemented API. Compatibility `context.task/child` types can coexist with callback-first documentation. Preserve stable history/step identity, typed errors, authority, cancellation, idempotency and replay/code compatibility when simplifying them. Use history-backed time and sleep; hiding ambient `fetch`, filesystem, timers, randomness or clocks in helpers does not make those effects managed. A long job chains bounded runs with `context.continueAsNew(input)` (one fresh run of the same workflow after this run's output validates; same principal); a workflow never calls its own handle.

**Schedules:** `schedule(options, handler)` supports fixed timing and typed dynamic definitions; supported workflow/job handles also expose scheduling forms. Verify overloads: fixed callbacks receive schedule context, dynamic callbacks receive input and context. A dynamic definition is not an active instance until configured through the supported instance API. Inspect cron/every/at, timezone, overlap, misfires, bounded catch-up, lateness, retries, instance revisions, occurrence identity and supported provider precision/cardinality. Configuration, immediate invocation and a future occurrence have distinct admission/evidence. Do not replace these with process timers. Occurrences run as the scheduler service with an empty trusted context unless a dynamic definition declares `authority: { runAs: 'principal', revalidate }`: each instance then records the principal (or the causal principal of a hook or workflow) and trusted context that configured it, and each occurrence runs as that principal under its RLS scope after `revalidate` confirms current authority. If authority was revoked, the instance pauses (`SCHEDULE_AUTHORITY_REVOKED`) until `.schedule()` runs again. Agentic apps use `agenticWorkspaceScheduleAuthority` from `@archimancy/start-agentic/schedule-authority`. Never carry a principal or tenant in schedule input, and never use a privileged role to reach a user's rows from a schedule.

**Signals:** `application.workflow.signal(id, { input, actions })` declares a decision; `emitSignal` issues a particular targeted/expiring decision. Its read/actions, matcher, references, subscriptions and projections are not ordinary events. Preserve issuance identity, responder/subject scope, expiry, action validation and replay/conflict behavior. A role declaration or persisted signal reference is not a valid authorized response. Use the approvals component when its product records/policy are needed instead of copying signal runtime machinery.

**Feeds:** `feed(id, { item, key, poll: { every?, fetch }, resync: { page }, handle })` consumes an external change feed. The framework tracks cursor, generation and handled identity. Select a `Scheduler` in the profile and supply a source adapter and handler. Each poll, delivery or resync page commits the handler's model writes, handled identities and cursor together. Keep effects safe to retry. Check the generation status and bounded resync rules before treating a poll as complete. A source `{ reset }` holds the feed (`resetRequired`) until an operator `resync()`, unless the feed declares `resync.automatic` (bounded backoff and attempt budget, then the same hold); `resync.retire` cleans up older generations in bounded steps, and `poll.startFrom` splits a feed without re-reading. For counts or rollups over shared rows, accumulate per-item changes in `context.page.state` (created by `page.state()`) and write one aggregate per key in sorted key order from `page.complete`, which runs once per page in the page's transaction after every `handle`; don't edit a shared row from each `handle`. Verify callback and target support against the installed declarations. The neutral feed inbox example at `examples/feed-inbox/src/application.ts` uses this contract.

**Sagas:** `application.transaction.saga(...)` owns explicit compensation/commit/observation. Inspect `transaction.step`, `transaction.commit` and compensation frontiers. Unknown acceptance stays unknown until observed or explicitly resolved; do not retry or compensate on an invented absence. This is distinct from both a local database transaction and a generic workflow.

Sources: `docs-site/src/content/docs/building-blocks/behavior/workflows.mdx`, `packages/archimancy/src/application-finite-jobs.ts`, `packages/archimancy/src/application-workflow-types.ts`, `packages/archimancy/src/application-schedule.ts`, `packages/archimancy/src/application-signals.ts`, and `packages/archimancy/src/application-sagas.ts`. Focused evidence includes `packages/archimancy/test/application-schedule.vertical.test.ts`, `packages/archimancy/test/application-signals.vertical.test.ts`, and `packages/archimancy/test/application-sagas.vertical.test.ts`, plus the selected runtime/compiler regressions. Lower-level registration/resolver helpers in tests are not preferred business APIs merely because they are exported.

## Models and native database operations

Promoted Drizzle tables retain native columns, relation/FK definitions and query capability. Add application operations/lifecycle only where needed. Cross-provider references are reconcile-checked, not foreign keys and not distributed transactions.

Use a native database query when relational semantics are required, but use the supported transaction-bound facade when the query must participate in a model edit. Trace admission, RLS/session scope and the actual connection; possessing a Drizzle object alone does not establish those guarantees. Preserve explicit global/shared access decisions. Keep business quotas, overflow rules and cross-writer lock contracts in the application where required.

Model lifecycle facts, user-authored events and external observations are not automatically the same log. Check durable publication, delivery position, retention and projection invalidation rather than assuming a shared global order.

Read `docs/native-models-and-live-queries.md` and `docs/commands.md`; use `docs/native-participant-paging.md` only for transaction-participant paging. Source entrypoints include `packages/archimancy/src/dsl.ts` and `packages/archimancy/src/query-gateway.ts`. Follow generated native execution for the selected path before making security claims.

Use conventional model operations for CRUD. For exceptional domain intent without an audited outcome, export an ordinary named function and use `Model.edit(...)` for the supported mutation boundary; expose or call that function through the relevant typed route, agent tool, task/workflow or processor.

When a mutation is a named domain operation that callers retry, that can end in a typed refusal, and whose outcome must be kept (an activation, a selection, a recorded consent), declare it on the model it mutates with `Model.operation(name, options, handler)`. The operation is the create of its `record` model: the record identity is the operation identity and idempotency key, so the command kernel replays the original outcome and refuses the same identity with different input. Its command input is exactly `{ <record identity>, ...input }`; `input` is an ArkType object whose properties are record columns. The framework stamps the record columns it declares among `requestDigest`, `operatedByPrincipalId`, `operatedAt`, `generation`, `outcome` and `rejectionCode`, writes the outcome, and refuses every direct create/update/delete of the record and of the target. In the handler, `await context.target(key, observe?)` opens the one target row (transaction-locked); `fence: 'request.expectedGeneration'` rejects a stale or exhausted generation there (`stale-generation`, `generation-exhausted`) and advances the target's `generation` on success; `target.update(patch)` stages the single target write; `context.reject(code, fields?)` ends with a declared rejection that is committed while the staged write is discarded; returning `{ outcome, ...fields }` commits success. Read other models with direct `Model.get(...)` calls; they become participants. The retained receipt read is opt-in: declare a view on the record with `applicationModelOperationReceipt(Record)` as its contract and `readApplicationModelOperationReceipt(Record, input, context.database(database))` as its body; the product keeps the read authorization. Grants name the returned operation (`Role.can(Operation)`). Never hand-write the receipt layer (digest, fence, stamps, rejection unions, receipt validators) in product code. See `docs/commands.md` (Domain operations) and `packages/archimancy/test/model-operation*.test.ts` / `packages/compiler/test/model-operation.vertical.test.ts`.

The exported historical DSL `command(...)` and compatibility registrar/types do not establish a supported custom-command authoring path; there is still no `.actions(...)`, `.action(...)` or `Model.on.command(...)`. Preserve key, expected revision, deduplication, domain errors and conventional command receipt/result semantics. Before-commit staged commands cannot be awaited for uncommitted results; inspect the installed diagnostic and supported invocation convention, rather than casting away their type. Public query pagination, participant `.findPage` and resumable query batches are different scopes.

`domainDecision.allow/deny/match` is a typed eligibility **value algebra**, not an authorizer, workflow or automatic evidence recorder. Its enclosing operation owns authority, invalidation and execution. Sources: `packages/archimancy/src/drizzle.ts`, `packages/archimancy/src/native-models.ts`, `packages/archimancy/src/application-models.ts`, `packages/archimancy/src/application-domain-decisions.ts`, and `packages/archimancy/src/application-managed-effects-api.ts`.

### Partial updates and explicit clearing

An omitted or `undefined` patch property leaves the current property unchanged (on insert, the column takes its default). On a native model, JavaScript `null` is SQL `NULL` in every nullable column, json/jsonb included, as in drizzle, so checks and `IS NULL` see it; a required json column stores JSON null instead, and both read back as `null` (a `{ column: null }` filter matches both). `clear()` is the explicit clearing intent: SQL `NULL` for a nullable native column (the same as `null`), property removal for a JSON-envelope model, and the way to clear an optional property whose type has no `null`. Required/unknown native fields reject clearing. Preserve identity/revision restrictions and don't JSON-roundtrip a clear-intent value through an unrelated serializer.

Sources: `packages/archimancy/src/application-model-update-contract.ts`, `packages/archimancy/src/native-model-update.ts`, and `packages/archimancy/test/native-model-update.vertical.test.ts`. Check native SQL rendering separately from envelope behavior.

## Managed models and Kubernetes operators

Supported relational models gain desired/observed status through `.managed(...)`. `application.crd(...)` promotes a Kubernetes model; `application.resource(...)` and SDK `crd/operator` forms cover resource/operator authoring. Use `Model.on.reconcile(...)` for continuous convergence and `.on.finalize(...)` for required deletion cleanup. Event-specific lifecycle names/semantics differ between native/Kubernetes families: inspect the registrar rather than assuming universal aliases.

Keep convergence idempotent; verify observed generation, conditions/status ownership, UID/revision preconditions, finalizers, requeue/retry, lease fencing and restart reconstruction. A successful callback or cached watch is not recovery proof. Handler code owns domain convergence; generic scheduling/status/finalizer machinery belongs upstream. Use declared secondary reads/watches, mapping and permissions; dependency capture does not grant blanket RBAC. `ManagedModelStore`, `OperatorRuntime` and `KubernetesCluster` bindings must agree. Explicit reusable SDK/application operator composition is valid, but do not add a controller wrapper to every managed model or invent `app.reconcile(...)`.

At the lower-level SDK boundary, inspect `sdk.watch(...).enqueue(...)`, `sdk.kubernetes.resource/connection`, `withPermissions` and the operator's declared capability descriptors before adding a raw client or cluster-wide watch. Secondary wakeups, read access, connection/credential injection and operation planning are separate contracts. Resource `plan(...)`/SDK status and schema helpers are for their supported operator/runtime boundary, not an alternative product command or deployment authority.

Read `docs-site/src/content/docs/building-blocks/lifecycle/managed-models-and-reconciliation.mdx`. Sources: `packages/archimancy/src/application-managed-models.ts`, `packages/archimancy/src/application-events.ts`, `packages/archimancy/src/application-operator-watches.ts`, `packages/sdk/src/runtime.ts`, and `packages/sdk/src/interfaces.ts`. Evidence: `packages/archimancy/test/application-managed-model-runtime.vertical.test.ts` and the selected PostgreSQL/Kubernetes provider tests.

## Queries, views, indexes, streams and finite batches

| Need | Prefer | Question that must be answered |
| --- | --- | --- |
| Authorized current read | Callable query or named model view | What is the admitted read context and invalidation contract? |
| Rebuildable search document | Index/search projection | Which canonical state and relationships feed it; how is it rebuilt? |
| Rebuildable derived state | Projection | Which sources, version and checkpoint authority define it? |
| Bounded maintenance over selected membership | Managed finite query batch/job | Snapshot, version pin, monotonic frontier or explicitly best effort? |
| Continuing event delivery | Stream event/batch handler | Partition order, acknowledgement, checkpoint and replay identity? |
| Analytical serving or immutable dataset query | Selected analytical/lakehouse capability | Freshness, mutation/publication and snapshot semantics? |

An ordinary page loop is not a resumable batch contract. A broker acknowledgement is not a completed business result. Search is not canonical state, and two providers satisfying similarly named capabilities need not offer identical consistency guarantees.

Read `docs-site/src/content/docs/building-blocks/behavior/batch-and-stream-processing.mdx` and `docs-site/src/content/docs/building-blocks/data/queries-and-live-views.mdx`. Search/index contracts are in `docs/rfp-v07-search-projections.md`; analytical contracts are in `docs/rfp-v08-lakehouse-query.md`. RFP status and observed implementation must be checked separately.

### Events, projection purity and live delivery

`event(...)` defines a versioned fact; emission uses the supported managed transaction, not an ambient logger. `application.events.of/from/all` select registered catalog contracts/producers, not every external event or a federated global log. Maintained catalog code rejects some cross-authoritative-database selections with `EVENT_MATERIALIZATION_REQUIRED`.

`application.stream(...)` binds delivery/retention/partition/authorization. Prefer `.onEvent(options?, handler)` and `.onBatch(options, handler)` for effectful continuing delivery; `.process(...)` remains a compatibility spelling in maintained source. Check callback arguments, stable consumer identity, partition order, concurrency, ACK/checkpoint atomicity, destination scope, retries/poison events, retention gaps and replay.

In maintained source, function-native `.onEvent`, `.onBatch` and `.project` infer stable identity from the callback's name and reject anonymous callbacks. Use a named function declaration or named function expression at those registrations; don't copy an anonymous callback shape from a different family. Renaming that callback can change the graph identity, so verify checkpoint/projection compatibility before treating it as cosmetic.

Projection transforms are synchronous and pure in maintained source. Do not put async enrichment, network calls or model commands in `.project(...)`: move effects to `.onEvent/.onBatch`. Distinguish online keyed state from analytical append/aggregation; declare source version/generation, snapshot/replay reconstruction, retention and rebuild/retire. Rebuild must not resend effects. Projection lifecycle/worker hooks are not arbitrary product effect hooks.

`.subscribe(...)` / `application.subscription(...)` expose authorized replay/live delivery, including supported SSE transport. Opaque cursors remain scoped to their contract/authority; verify expiry/gaps, reconnect, revocation and bounded failure suspension. A browser subscription is not a durable processor. `application.aggregate(...)` is specialized indexed-resource reduction into target status, not an alias for every projection or SQL aggregation.

Sources: `packages/archimancy/src/application-event-catalog.ts`, `packages/archimancy/src/application-reactive.ts`, `packages/archimancy/src/application-builder.ts` (`aggregate`), `packages/archimancy/src/stream-processor-runtime.ts`, and `packages/archimancy/src/stream-subscription-gateway.ts`. Rebuild evidence: `packages/archimancy/test/projection-rebuild-runtime.vertical.test.ts`.

### Query, search and index distinctions

`Model.query(...)` / `application.query(...)` expose bounded answers; inspect authorization, budgets, dependency capture and actual result types. A model view or projection query needs its own freshness/materialization/invalidation contract; the word “view” alone proves none. Query `.onBatch(...)` requires a portable ordered selection and a provider-supported consistency mode—arbitrary SQL does not become resumable automatically. Verify deterministic order and how a contiguous committed frontier advances under concurrency.

Distinguish the `Search` capability, `application.index(...)`/model search facets, online `IndexStore`, resource index/cache and native PostgreSQL indexes. Relationship-aware search requires related-row invalidation and rebuild as well as document mapping. Lexical search does not imply vector/semantic search: verify the requested operation/schema/adapter. Sources: `packages/archimancy/src/application-queries.ts`, `packages/archimancy/src/application-query-selection.ts`, `packages/archimancy/src/application-query-batching.ts`, `packages/archimancy/src/application-search.ts`, and `packages/search/src/index.ts`.

## Object storage, analytics and lakehouse

`application.objectStore(...)` is an application boundary backed by `ObjectStorage`. Distinguish immutable/mutable mode, server operations, browser signed intents, verified completion, deletion and retained references. An opaque key or signed URL is not permission to attach an object to another tenant's model. Preserve size/content-type/expiry/access bounds, server-generated identity and provider-verified completion receipts; do not trust client-reported metadata or expose provider credentials.

`AnalyticalDatabase` / `Analytics` serve analytical answers; lakehouse dataset/publication/query capabilities govern object-backed datasets and snapshots. They are not the transactional database, an operational projection or arbitrary bucket listing. Verify manifest/artifact identity, schema evolution, publication authority, partition/scope pruning, budgets, freshness and cancellation/terminal receipts. Uploaded objects do not establish a published dataset. DuckDB/local success does not qualify another provider's distributed consistency.

Sources: `packages/archimancy/src/application-object-storage.ts`, `packages/archimancy/src/application-object-storage-runtime-handle.ts`, `packages/archimancy/src/application-object-storage-gateway.ts`, `packages/archimancy/src/application-lakehouse.ts`, and `packages/archimancy/src/application-lakehouse-conformance.ts`. See `packages/archimancy/test/application-object-storage-gateway.vertical.test.ts` and selected analytical/lakehouse runtime tests.

## HTTP, identity, authority and MCP

**HTTP:** `application.http(...)` offers typed `.post(...)`, existing-query `.get/.postQuery` bindings, and `.webhook(...)`. These differ from raw `application.server/api` routes. Preserve one operation/policy when exposing a query, and don't turn mutations into GETs. Verify raw webhook payload/signature before admitted work; a provider-signed verification belongs inside the route's `authenticate`. A provider's ownership verification (a GET challenge, a POST echo or subscription confirmation) is the same route's `verification: { style: 'query' | 'body', respond }`, never a second raw server, which the deployment does not place. Inject the provider's scheme from `@archimancy/webhook-schemes` (`WebhookScheme.named(...)`, one profile-selected implementation with Secret key references, `unconfiguredWebhookScheme` where a profile binds no secret) and call its `verify`/`authenticate` through `privateProviderOperation`; keep topic and event mapping in the application. Refuse with `ApplicationWebhookRefusalError` so the framework owns the status and logs only the code. A webhook that must answer with its own headers declares them in `responseHeaders` (at most 8 unreserved lowercase names) and sets only those. To refuse a request with a product status and code, throw `ApplicationRequestError(status, code)` rather than a plain coded `Error`; clients read it back with `applicationRequestErrorFromResponse`. Supplied tenant/event IDs are not trusted identity. Preserve handler admission, idempotency, deadline/abort and workflow/job observation boundaries; accepted work and completed work are different results.

**Authority:** `IdentityProvider`, `Authorization` and `OAuthAuthorizationServer` are separate capabilities. `trustedContext(...)` / `postgres.rls(...)` connect admitted scope to data access; assigning a request property does not make it trusted. Roles, permissions, `serviceIdentity`, `oauthClient`, operation selectors/requirements/policies and outcomes express application authority. A captured dependency, graph edge, typed reference, deployment profile or public path grants no permission. Check explicit `.public()` and internal authority deliberately. `application.outcome(...)` is an observation/verifier contract, not permission to fabricate a result. Trace generated principal→ingress→handler→data/effect ownership before removing repetitive product guards.

**MCP:** `application.mcp(name, options)` publishes selected operations as tools; `application.mcp.client(name, options)` binds a remote server. There is no builder `.mcp.server(...)` in the maintained registrar. `@archimancy/mcp` supplies the protocol/runtime contracts. Publishing a tool is not a grant, a model's proposal is not approval, and a remote schema is not a trust decision. Preserve OAuth audience/resource/scopes, per-tool policy, request/response bounds, timeout/concurrency and credential ownership; check which protocol revisions and session model the installed `@archimancy/mcp` serves (stateless serving changes what a session can hold) before relying on per-session state. Reuse operation authority rather than another tool permission catalog.

**Approvals:** `@archimancy/approvals` owns review/observation records; canonical grant requests, issuance, consumption and revocation belong to `@archimancy/operations`. Workflow signals can own a durable decision wait, but must not become a parallel grant authority. Payment execution still needs its admitted, receipt-bearing effect after approval. The `ApplicationApproval*` contracts, operation approval policies and `@archimancy/approvals` (including `./gate` and `./schema`) are routed here. An approval row alone does not enforce an operation.

Sources: `packages/archimancy/src/application-http.ts`, `packages/archimancy/src/application-authority.ts`, `packages/archimancy/src/trusted-context.ts`, `packages/archimancy/src/application-mcp.ts`, `packages/identity/src/index.ts`, `packages/mcp/src/index.ts`, and `packages/operations/src/index.ts`. Read `docs-site/src/content/docs/learn/concepts/effects-and-unknown-outcomes.mdx` for provider effect/receipt contracts. It does not introduce application `operation()` or `effect()` registrars; product code calls public capabilities rather than rebuilding the effect kernel.

### Gateways and transport selection

Use `application.gateway(name, { queries, commands, subscriptions, ... })` to expose existing admitted operation handles and reactive delivery through the application transport. Prefer `application.http(...)` when authoring a typed product route or webhook. A raw server/API route is an escape hatch with its own admission/serialization obligations, not an equivalent automatically authorized operation. `createApplicationFetchGateway(...)` is the framework-neutral adapter seam when mounting the existing query/command/stream/object runtime into a Fetch-compatible host; do not write another admission kernel.

Gateway `visibility: 'internal'` carries generated workload calls without creating a browser-facing operation route. It does not itself enforce network isolation. The maintained default is `public`; this is transport visibility, **not** anonymous authorization. Preserve the selected identity provider or explicit gateway admission override, command policy, signed/scoped cursor secret, subscription limits and lifecycle readiness/close. A reverse proxy, public ingress or gateway declaration does not grant data access. `WorkflowGateway` is a separate workflow-admission provider capability, not a replacement name for this application gateway.

Sources: `packages/archimancy/src/application-reactive.ts` (`ApplicationGatewayOptions/Binding`), `packages/archimancy/src/application-gateway.ts`, `packages/archimancy/src/query-gateway.ts`, `packages/archimancy/src/command-gateway.ts`, and `packages/archimancy/test/application-gateway.vertical.test.ts`.

## Failure handling and outcome observation

| Failure | Meaning and authoring response |
| --- | --- |
| Typed domain rejection | A business decision, not automatically an infrastructure retry. Preserve the operation's declared error payload and durable result/receipt. Inspect `DurableCommandRejectedError` or `ApplicationDurableError` at the corresponding boundary. |
| `ApplicationModelRevisionConflict` | The expected version no longer matches. Re-read and re-evaluate product intent; don't silently drop the precondition or blindly repeat an effect. |
| `ApplicationRequestError` | A deliberate product refusal with an HTTP status and stable code (for example a client that must restart a cursor). Branch on the code, not the message; it is not an infrastructure retry signal. |
| Authentication/authorization or context failure | Admission was not established or is no longer valid. Do not reinterpret it as empty data, an anonymous principal or retry permission. |
| Execution failed/cancelled | A terminal run/attempt observation under that family's contract; distinguish logical run from attempt and effect receipts before deciding recovery. |
| Observation aborted/timed out/provider unavailable | The caller could not observe completion. `ApplicationWorkflowObservationError.failure` distinguishes these cases; it does not establish that the durable run failed or was cancelled. Reattach using the same run identity rather than starting a duplicate. Other execution families have their own error/result types. |
| Event log refused a command | `ApplicationTaskOperationFailedError` with `failure: 'event_log_refused'` (HTTP `500 event_log_refused`): the event log refused the admitted command permanently (`ApplicationEventLogRefusalError`, `eventLogRefusal.code` an `archimancy-eventlog-*` diagnostic such as a broken binding, wrong stream, refused permission or a message over the log's limits). Nothing ran. Fix the event log or the request; a retry with the same idempotency key publishes it again. A provider reports only refusals its own error taxonomy calls permanent; every other publication failure is transient and the call waits for the outbox relay. |
| Event log refused an event | Nothing fails at the call: the event's outbox row records the refusal (`archimancy-eventlog-*` code), the later events of its partition (`partition_key`) are held behind it, including new ones, and every other partition keeps publishing. The relay logs `archimancy-event-outbox-refused`; the command processor reports `degraded` / `event-outbox-refused` with refused and held counts. An operator calls `replayEventOutboxRefusal(id)` on the operations authority runtime after the fix (it is delivered, then the held events in order; refused again, they stay held) or `dismissEventOutboxRefusal(id)` (settled undelivered, held events released). Transient failures retry in order. |
| Unknown external outcome | The provider may have accepted the effect. Preserve the logical ID and observer/receipt contract; timeout alone does not justify replay or compensation. |
| Cursor expiry/retention gap/bounded query failure | The requested read/replay contract cannot be honored. Use its explicit reset/rebuild/re-query path rather than returning a silently incomplete success. |

Avoid catch-all `return []`, unconditional retries, and matching error message strings when a public discriminant exists. Cancellation of observation, cancellation of durable execution and cancellation of an external effect are different actions. Sources: `packages/archimancy/src/workflow-runtime.ts`, `packages/archimancy/src/relational-runtime.ts`, `packages/archimancy/src/model-command-postgres-runtime.ts`, and the selected job/stream/search public error declarations.

## AI, ML and maintained components

| Family | Use | Boundary to verify |
| --- | --- | --- |
| `AI.model(...)`, application agents, TanStack AI adapter | Generation, tools, conversation and streaming | Logical capabilities, tool authority, execution identity, persistence, attempt/usage/unknown-outcome evidence, server-only credentials |
| `StructuredGeneration` | Bounded schema-bound generation | Valid schema is not factual correctness; check cancellation, idempotency, usage and provider maturity |
| `ML.model(...)` | Versioned predictive artifact | Artifact digest/version, locality, supported operations, batch positions/partial failures—not a conversational agent |
| `WebSearch` / `SourceRetriever` | Discovery versus bounded retrieval | Snippets are not fetched evidence; preserve provenance, limits, URL/network policy and credentials |
| `ResearchEvidence` / research agent | Maintained evidence-backed research | Evidence authority/provenance and agent decisions remain distinct from product research policy |
| Code-agent/workspace/process/repository capabilities | Explicit agentic software execution | Package maturity, workspace/sandbox ownership, process/network/effect permissions; no implicit deployment/publication authority |

`application.agent(...)` is not `application.actor(...)`. A tool loop does not serialize keyed state or automatically become a durable workflow. Inspect tool/approval policy, conversation persistence, attempt recovery and durable caller integration. Reuse TanStack AI for its chat/tool/stream protocol and Archimancy for its documented admission/application/effect boundaries.

Inspect `researchAgent(...)` and `codeAgent(...)` before hand-assembling those maintained specializations. They compose existing agent/actor/capability contracts rather than adding another generic execution primitive. Check required publish/evidence tools or harness/workspace/source/process bindings, budgets, cancellation and workspace disposition. A source-level composition is not proof of qualified distributed execution. Proposed `ProcessActorRuntime`/isolated process capacity must not be advertised as shipped merely because an RFP exists.

Typed probabilistic decision inference is `ML.decision(id, { state, questions, calibration?, maximumCandidates? })`, a specialization of `ML.model(...)` (choice, boolean and score questions with complete distributions), not an authorization decision or an application registrar. `localDecisionProvider(...)` binds a served model; `createDecisionJournal` and a `DecisionInvocationStore` give each invocation a recorded result, and a pending one refuses with `DecisionInvocationPendingError` rather than answering twice. Inspect candidate/question schemas, complete distributions/abstention, invocation identity/journaling, immutable model evidence and exact role/provider qualification; `@archimancy/ml/decision-conformance` is the provider conformance suite. A schema-correct distribution does not prove prediction quality or authorize a product action. This is distinct from deterministic `domainDecision` values and must not absorb product rights/policy. Sources: `packages/ml/src/decision-inference.ts`, `packages/ml/src/decision.ts`, `docs/decisions.md`, `packages/research/src/research-agent.ts`, `packages/code-agent/src/code-agent-definition.ts`, and `docs/rfp-v09-typed-decision-inference.md` (intent versus implementation). Bind a decision model with `decisionModelProvider` from `@archimancy/ml/decision-model`: a safetensors source (Hugging Face repo and revision, directory, or object-store prefix), a serving adapter (Strands Decider's System One is the first), and a loopback, cluster or https endpoint; weights without a declared license are refused.

Before duplicating SaaS mechanics, inspect maintained `@archimancy/agents`, `conversations`, `approvals`, `artifacts`, `evals`, `usage`, `operations-ui`, `billing`, `notifications`, `integrations`, `documents`, `knowledge` and `data-lifecycle`. Reuse their actual module exports and provider seams through `application.include(...)`; package names do not promise every desired feature. Usage accounting, entitlement policy, payment receipts, notification delivery, retention and document permissions remain distinct. An approval row alone does not enforce an operation. Keep product semantics in the product, without copying a package runtime or adding a second graph. Approval gating and grant boundaries are covered under [HTTP, identity, authority and MCP](#http-identity-authority-and-mcp).

Sources: `packages/ai/src/index.ts`, `packages/ai/src/contracts.ts`, `packages/ai-tanstack/src/index.ts`, `packages/archimancy/src/application-ai.ts`, `packages/archimancy/src/structured-generation.ts`, `packages/ml/src/index.ts`, `packages/web-search/src/index.ts`, `packages/web-retrieval-http/src/index.ts`, `packages/research/src/index.ts`, and `packages/code-agent/src/index.ts`. Each maintained component above has `packages/<name>/src/index.ts`; follow its manifest exports/re-exports instead of guessing umbrella imports. ML evidence: `docs-site/src/content/docs/building-blocks/ai/typed-ml-models.mdx` and `packages/ml/test/ml.vertical.test.ts`.

## Application assembly and providers

For domain decomposition, grouping API/workflow/event handlers, or choosing shared versus separate workloads, read [composition and deployment grouping](system-boundaries.md). Modules, runtime families, provider dependencies and physical placements are different boundaries; the same group name across families does not merge their infrastructure.

Keep reusable domain declarations separate from concrete assembly choices. Reuse module exports and declared capabilities instead of inventing a parallel service locator or handing raw connection secrets through business code. Provider selection must retain required guarantees, not merely produce a compatible TypeScript type.

Profiles are optional assembly policy; concrete typed bindings carry infrastructure/runtime/configuration requirements. Binding an existing service keeps its lifecycle external. Owned local infrastructure belongs to one API-owned Alchemy lifetime; TypeKro composes Kubernetes resources beneath it. Do not add a separate supervisor resource plan or a second target selector to bypass failed admission.

Read `docs-site/src/content/docs/learn/concepts/profiles-providers-injection.mdx` and `docs/rfp-v09-profiles-and-concrete-provider-bindings.md`. `examples/chirp-start/src/providers.ts` is a maintained integration example, not a minimal template or proof of every profile's qualification. For local lifecycle diagnosis, use `docs/local-application-lifetime-map.md`.

`app(...)` / `kubernetesComposition(...)` own one graph. Prefer `module(name, options?, setup)` and `application.include(...)` for reuse with ordinary returned exports; do not hand-build hidden metadata or require result freezing. `defineApplicationModule` remains a compatibility/lower-level adapter. Check stable inclusion identity, cycles and schema availability before setup.

Use named capability qualifications for distinct instances. `database.bind(...)` can attach schema/migrations to an already-provided database without provisioning another. `config/secret` source bindings, installation spec and supported graph expressions defer configuration without plaintext secrets; legacy target/installation APIs may remain exported without being the new golden path. Do not prematurely branch on deferred values with ordinary JavaScript or remove compatibility identities without their migration contract.

`application.infra(() => ...)`, TypeKro factories and `install(...)` serve infrastructure/child-application composition. `expose(...)` with `HttpExposure`, `Certificate` and `DnsPublication` expresses hostnames, TLS and DNS, separately from application identity; a Service/certificate declaration is not public readiness proof. Provider extension APIs (`defineApplicationProvider`, capability implementations/runtime construction, `privateProviderOperation`) hydrate private clients/credentials behind public capabilities; they are not mandatory handler ceremony. Generated-runtime resolvers/stores should not become product-level service locators.

On Local, warm edits replace a changed member in its running process through the profile's member-slot provider (the default is `@archimancy/biomancy`; an ineligible default falls back, an explicit choice refuses). `localProcessMemberReplacement` opts a profile out. This is development lifecycle policy, not application behavior; restart semantics still have to hold.

Sources: `packages/archimancy/src/application-builder.ts`, `packages/archimancy/src/application-modules.ts`, `packages/archimancy/src/application-assembly-profiles.ts`, `packages/archimancy/src/application-configuration.ts`, `packages/archimancy/src/application-capability-implementation.ts`, and `packages/archimancy/src/application-provider-construction.ts`.

### Supporting capabilities and graph configuration

| Capability | Select it for | Not a substitute for |
| --- | --- | --- |
| `EventLog` | Durable committed-fact/command transport with explicit replay/identity/retention | A globally ordered business database or operational telemetry |
| `Queue` | Declared queued-work transport where its contract is required | A replayable event catalog, workflow history or completed business receipt |
| `EventSource` | Source/watch capability feeding a declared consumer | Generic durable history or automatic event federation |
| `CounterStore` | The declared atomic-counter capability | Cross-model quota atomicity or a universal distributed lock |
| `application.runtimeSecret(name, options)` | A secret value the application itself generates, rotates and revokes at runtime (for example a signing secret it hands out), sealed in the framework vault, written by named writers and read by named reader implementations | Deployment-time `Secret` configuration, or returning secret material from a retained command result |
| `CredentialStore` / `Secret` | Credential references and selected secret delivery | Application authorization, plaintext graph configuration or permission to read another provider's private credentials |
| `ApplicationHost`, `KubernetesCluster`, `ContainerRegistry`, `HarborInstallation`, `CelldOperator`, `FiniteExecutionHost` | Typed execution/build/control-plane dependencies | Domain state or a parallel target/installation selector |

Database access is per workload: Local gives each workload its own PostgreSQL login role per database, with grants inferred from what it declares (tables of models it writes, read access for models its queries read, the framework tables, runtime-secret functions), and readiness names a store that still keeps the shared runtime role (`POSTGRES_WORKLOAD_ROLE_DEFERRED`). Declare reads and writes through models and queries rather than raw SQL on undeclared tables; never hand-grant around a refusal. See `docs/per-workload-postgres-roles.md`.

An exported token is not evidence of a callable domain method, maintained implementation or qualified profile. Check the selected constructor and runtime-access operations. Some capabilities are dependencies of generated components rather than APIs business callbacks call directly. Reuse that binding instead of creating a low-level client or provider name switch.

Use `application.defaults(...)` only for documented defaults in the existing assembly; use profile/provide/inject for explicit selected capability policy. `select`, `when`, `any`, `all` and `interpolate` express deferred installation-derived values; evaluate their actual graph semantics rather than branching eagerly in JavaScript. `selectProvider/selectTarget` and target-fluent constructors remain compatibility surfaces, not a mandate to extend legacy assembly. Installation instance/connect/configure, implementation plans and child `install(...)` describe deployment/lifecycle ownership, not ordinary runtime domain calls. Container/image helper functions describe artifacts; building, pushing and deleting still require their normal authorization.

Source: `packages/archimancy/src/application-providers.ts`, `packages/archimancy/src/application-builder.ts`, `packages/typetainer/src/index.ts`, and `docs-site/src/content/docs/deploy/read-a-deployment-plan.mdx`.

## Observability and operational evidence

Select `Observability` for the supported local, ClickStack, CloudWatch or OTLP implementation and use `telemetryPolicy(...)` for bounded logs, metrics, traces, baggage and redaction. Preserve principal/causal/execution identity correlation across generated boundaries, but don't put raw payloads, credentials, bearer material or unbounded per-user/request IDs into metric dimensions. Sampling, exporter degradation and retention mean a missing trace is not proof an operation never happened. Operational spans/logs are not the canonical application event catalog, durable effect receipts or grant audit authority.

Redaction is a policy at the owning boundary, not a reason to serialize secrets and hope an exporter removes them later. Reuse existing runtime instrumentation rather than manually generating application success evidence or duplicating semantic spans. Telemetry carrier/resolver/install helpers support framework/provider integration, not a second application context transport. `operations-ui` presents redacted evidence; it does not grant operator resolution authority merely by rendering an action.

Sources: `packages/archimancy/src/application-providers.ts` (`Observability`, `telemetryPolicy`), `packages/archimancy/src/application-telemetry-runtime.ts`, `packages/runtime-otel/src/index.ts`, and `packages/operations-ui/src/index.ts`.

## Browser integration and Starts

`@archimancy/client` owns typed query/operation transport and observation. `@archimancy/react` provides query/mutation hooks, providers and hydration; prefer operation handles when supported over unrelated string catalogs. Pending/accepted mutation is not committed state. Preserve terminal observation, revision/invalidation, errors, reconnect and stale-data behavior. SSR cache/hydration must retain request identity/scope rather than share a user's data with another.

`@archimancy/tanstack-start/server` and `/vite` are intentional subpaths, not a promised root export. TanStack/React own routing/rendering; Archimancy need not become another frontend framework. `@archimancy/start-agentic` supplies maintained modules, profiles, a small generated shell and product/operational integration—not a forked framework, second graph or every feature enabled by default. Inspect exported definition/generator/profile contracts and generated routes before copying runtime code.

Sources: `packages/client/src/index.ts`, `packages/react/src/index.ts`, `packages/tanstack-start/src/server.ts`, `packages/tanstack-start/src/vite.ts`, and `packages/start-agentic/src/index.ts`.

## Journeys and testing

`journey()` is the application-native acceptance abstraction. It is development/testing-only and uses explicit identity fixtures, public operations and normal admission. Match required modes/adapters to the behavior under test. Fixtures cannot replace the public operation whose behavior is being accepted; cleanup must be ownership-aware.

Read `packages/testing/src/journey.ts` for the installed-equivalent context and runner contract. See `examples/chirp-start/src/journeys.ts` for a small maintained browser journey and `packages/testing/src/native-model-operation-runtime.ts` for deterministic model tests. `docs/rfp-v09-journeys.md` explains intent but may be ahead of supported adapter behavior. Embedded environment proposals do not establish current clocks, draining, scripted effects or distributed equivalence.

For a race or lifetime claim, distinguish a hand-built mutable-context double from the context delivered by the generated runtime. A test that demonstrates what a malicious fake can mutate does not by itself establish a production context-integrity defect. Conversely, a frozen object does not prove revocation/commit revalidation is correct; follow that actual execution boundary.

Warm compilation, hot reload, embedded/deterministic execution, built packages and real distributed services establish different facts. Inspect actual `@archimancy/dev` / testing exports before recommending a development control API. A proposal is not evidence that an installed clock/draining adapter exists.

## Package discovery and development skills

Start with the [building-blocks catalog](building-blocks.md) to find the maintained owner. The catalog identifies the package's public imports, extension seam, example and open friction. Read the declarations and evidence that match the consumer's installed package.

Run `bun run archimancy-skills install` from the consumer root to install the copy bundled with its pinned `@archimancy/dev`. Tooling can use `installArchimancyDevelopmentSkills()` from `@archimancy/dev/skills`. Use `archimancyDevelopmentSkills()` to discover bundled topics and entrypoints.

## Coverage and maintenance

Read [the public-surface map](public-surface-map.md) when auditing completeness or extending this skill. Its machine-readable dispositions and checker account for the current package/entrypoint inventory, umbrella exports and nested authoring declarations; they distinguish guide coverage from deliberate exclusions. This is surface accounting, not a claim that every overload has a tutorial or every provider is qualified.

When updating this guide, inspect all three sources of omissions:

1. Actual umbrella package `exports`, `src/index.ts`, builder/scope interfaces and SDK re-exports. Follow nested handle methods: a root-symbol scan misses actors, lifecycle, query batches, schedules and signal actions.
2. `docs/v0.9-public-contract.json` and feature-package manifests/entrypoints. Reconcile foundation models/identity/operations/AI/ML/MCP, maintained modules, web/Start, testing/dev and provider/deployment families. The contract inventory is navigation metadata, not installed availability or qualification evidence.
3. An actual example or focused regression for the recommended choice. Label gaps and compatibility differences rather than presenting RFPs or worker APIs as authoring advice.

Runtime adapters (`runtime-*`, identity/payment/notification/search/retrieval implementations), deployment/compiler/CLI/TypeKro packages, SDK/Core and container helpers support the families above. Inspect them for lifecycle/extension diagnosis, not as interchangeable application registrars. Deliberately not golden-path advice: generated-runtime installers/stores, historical command adapters, legacy target assembly and test-only deterministic constructors. This family map should be reconciled when public contracts change, without turning it into an exhaustive copied API manual or new release gate.

## Efficient review handback

Prefer a small number of actionable findings over a feature inventory. Report the public operation and user-visible consequence, affected source/artifact identity, evidence level, friction classification and owning next action. Explicitly identify untested conditions. For changes, state the adopted artifact and original-journey result separately from supplier tests. Product/private fixtures and credentials do not belong in a public framework skill or regression.
