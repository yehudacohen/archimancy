---
name: archimancy-authoring-review
description: Author, refactor, or review Archimancy applications and their developer experience across models, actors, workflows, jobs, events, queries, providers and maintained components. Not unrelated application code or deployment authorization.
---

# Archimancy authoring and review

Start with the [capability lookup](references/building-blocks.md#which-package-should-i-use) before implementing or reviewing an Archimancy capability. Inspect the suggested package's contracts, examples and open limitations. Reuse or extend the owning building block and fix generic gaps in Archimancy with a neutral regression test.

Express product intent with the smallest supported public API. Classify framework friction before changing its owner. Verify this guidance against the consumer's installed `@archimancy/dev` and the package that owns the capability.

## The composition model and deployment grouping

You write a program of building blocks; modules group code by feature; profiles inject the infrastructure; the compiler decides the processes. Keep four boundaries apart: feature (the `module(...)` that owns tables, models and operations), execution contract (route, command, workflow, stream handler, query), physical placement (which units share a process, Pod and scaling policy) and authority (who may call what). A module is not a deployment unit, and the same `group` name in two families never merges them.

- Defaults: routes share their `application.http(...)` server; model commands share one processor per database binding (`<database>-commands`); workflows share one worker group per engine; each stream handler is its own unit until handlers share `processor.group`.
- Local runs one process per unit. Kubernetes runs one container per unit and packs compatible background containers into shared Pods, which is not process sharing.
- Keep servers and groups few; split only for a recorded reason (`authority`, `load`, `failureDomain`, `cadence`, `runtime`).
- Choose production placement in a profile layout (`profile.defaults({ layout })`), not in source.

Read [composition and deployment grouping](references/system-boundaries.md) before designing or reviewing decomposition, handler placement, shared workers or deployment cost, and verify the generated placement before prescribing a change.

## Establish the actual contract

Inspect the consumer's manifest, lockfile, resolved package location and relevant emitted declarations. Record exact versions/artifact identities when they affect the answer. A workspace alias, maintained source checkout, prerelease artifact and installed consumer can expose different behavior despite similar version labels.

Use the smallest relevant evidence: matching public declarations, a canonical example or focused regression, and a compiler diagnostic when diagnosing compilation. Follow the package's public declaration re-exports and file inventory before guessing implementation filenames. Prefer existing graph/operation/plan introspection when available; catalog tool names are not proof that a tool exists in this environment. An accepted RFP describes intended semantics, not necessarily installed functionality. Missing evidence limits the conclusion; it need not stop a useful review. Never silently substitute `latest` documentation for the installed contract.

Before adding an API, provider, adapter or harness, inspect the existing owner implementation, examples, tests and recovery path. Resolve a missing selected dependency edge in its executor rather than inventing a second assembly mechanism. Use only documented public package exports in product code; do not patch `node_modules`, generated output or private framework internals.

Read [rules learned the hard way](references/rules-learned.md) before writing or reviewing models, mutations (`Model.update`/`Model.edit`/`Model.operation`/`app.command`), actors, workflows, schemas, feeds, routes, gateways, MCP tools, bulk/performance-sensitive paths, or tests.

## Choose the smallest construct

Read [the construct guide](references/construct-guide.md) for the affected construct and its boundaries; do not load unrelated reference documents.

For a completeness audit or a new public construct, use [the public-surface map](references/public-surface-map.md) and its bounded checker. Every inventoried surface must be routed to guidance or explicitly excluded with a reason; navigation checks alone do not prove semantic coverage.

- Keep ordinary computation and callback handlers as ordinary functions. Use `workflow(...)` when execution must survive suspension/retry/restart, not merely because a function is async.
- Use `application.actor(...)` for keyed serialized state, a job for finite retryable work, a schedule for time-based admission, and a signal for a typed authorized decision. These are distinct contracts, not deployment choices for the same callback.
- Promote native schemas into models where application semantics are needed. Preserve Drizzle relationships and constraints; do not duplicate them in a second schema or universal ORM.
- Choose a callable query/view for reads, an index/projection for derived data, a managed finite batch for bounded work, and a stream handler for continuing delivery. Similar callback syntax does not make their consistency contracts interchangeable.
- Compose application requirements through typed capability injection and concrete provider bindings. Profiles select optional assembly policy; they are not a second application graph.
- Inspect maintained AI/ML, identity, HTTP/MCP, storage and SaaS components before implementing a parallel subsystem. The construct guide distinguishes application APIs from provider/generated-runtime extension seams.
- Use source-owned journeys for user-observable behavior through public operations and normal admission. Do not add a parallel story DSL or production orchestration in tests.

Prefer callback-first forms verified in the exact artifact. For example, the maintained `workflow(id, contract, handler)` overload omits empty options; durability options remain explicit when needed. Do not mechanically replace supported compatibility forms or `context.child(...)` until the proposed direct call compiles and preserves recovery, authority and effect semantics in that cohort.

## Preserve the non-obvious boundaries

**Transactions and effects.** Identify what commits atomically, what is staged, and what runs after commit. Native SQL is not proof of framework admission, outbox delivery or replay. Use declared transaction participants and supported managed boundaries; do not copy inbox/outbox, locks or transaction lifetime machinery into the product. Follow the exact staged-command contract rather than awaiting a command that cannot execute until commit. External effects are not atomically committed with PostgreSQL merely because they appear in the same callback.

**Authority.** Product policy owns membership, eligibility, evidence rights and business fences. The framework owns only its documented admission, context propagation, lifetime and revalidation guarantees. Trace the generated execution path before attributing either responsibility. Payload tenant IDs are not admitted identity; a selection or dependency edge grants no permission. Do not remove guards because they look repetitive, nor add rechecks after every await by habit. Reuse unchanged existing evidence for semantic-preserving readability advice; reproduce the relevant boundary before claiming a different guarantee or race behavior. Advice does not authorize implementation. Native writes and shared/global models need explicit supported authority semantics.

**Durability.** Direct async calls outside durable scopes are ordinary execution. Within a durable scope, verify which captures/calls become managed effects and which ambient effects are refused. At-least-once delivery requires retry-safe effects and stable idempotency identities; retries do not imply exactly-once external outcomes. Never bypass a compiler refusal by hiding an effect in a dynamic call, cast or hand-built context.

**Infrastructure.** Reuse the selected typed binding for owned or explicitly external installations. Missing concrete bindings must be diagnosed, not replaced with ambient endpoints. Owned local lifecycle belongs to the framework's Alchemy graph; Kubernetes resources go through TypeKro under Alchemy. A connection to externally owned infrastructure does not transfer lifecycle ownership. Preserve documented compatibility identities and migration contracts.

## Classify friction before proposing a fix

For each consequential awkwardness or failure, state the evidence, affected public operation, classification and next action. Multiple causes can coexist; don't force a confirmed defect where evidence is insufficient.

| Classification | Evidence and response |
| --- | --- |
| Necessary business semantics | Show the product invariant. Keep it in the product; simplify presentation without weakening it. |
| Existing supported API not used correctly | Demonstrate a supported equivalent against the exact cohort. Refactor the consumer and preserve its journey. |
| Missing generic guarantee | Compare the promised contract with required behavior. Treat it as a hypothesis until a minimal public reproduction or explicit contract gap establishes it; route generic source work to its owner. |
| Reproducible runtime/compiler defect | Capture expected/observed behavior, exact inputs/versions and the smallest public reproduction. Fix upstream with a domain-neutral regression; no product-owned mechanism copy. |
| Consumer adoption/version lag | Identify where the fix exists and what is actually installed. Build/pack/adopt through the authorized owner path and rerun the original failure; a merged source fix is not consumer resolution. |
| Stale/resolved or insufficient evidence | Reconcile current source and unchanged evidence. Close stale claims explicitly; otherwise name the missing observation without prescribing a speculative rewrite. |

### Diagnosing a compile refusal

Reproduce with the consumer's own build or check script and its profile, record the profile and the exact Archimancy artifact identities, and never compare results across profiles. Look the diagnostic code up with `archimancy explain <code>`: it prints the code's written guidance, or says the code has none yet, with a link to its entry in the diagnostics reference. Guidance belongs to the diagnostic's declaration in `packages/compiler/src/diagnostics/index.ts`, not to the docs. Try `archimancy plan` and `archimancy doctor` too before reading framework source. Then classify with the table above: a diagnostic naming the consumer's declaration that a documented option fixes is a consumer fix; a clean install of the exact artifacts that behaves differently from the workspace is environment or adoption lag (reinstall fresh and compare); a public API used as documented that still refuses, with a control variant that passes, is a framework defect. For that, build a minimal neutral reproduction from public calls only, a passing control and the failing case, and hand it to the owner with expected and observed behavior, exact commands and artifact identities, and the journey it blocks; don't patch installed packages or add a fallback. Done means the original command passes on the exact artifact, or the reproduction and handoff exist while independent work continues.

This is a reasoning aid, not a required report for every function. A useful finding has a concrete location, consequence and condition under which it occurs. Distinguish preference or readability advice from correctness defects. If the request is diagnosis/review only, do not implement or message other owners without authorization.

## Starting a new application

Start from `create-archimancy` (a TanStack Start application with the Archimancy overlay), `@archimancy/start-agentic` or the nearest maintained consumer rather than hand-rolling structure. Keep one small root (`app(name, ...)`) and put features in their own folders and modules. Depend only on exact Archimancy package artifacts, never on workspace paths or another application's `node_modules`. Profiles are the only assembly selector; qualify each profile separately. Get the ordinary loop green first (typecheck, lint, tests, build, then the compile check for each profile), then run one original journey on one configuration, restart and read back. Label each result as a fixture, isolated or original run; a fixture pass is not user-visible progress.

## Production-Parity & 5-Primitive Pattern

Follow the **5-Primitive Archimancy + Kubernetes Recommended Pattern** (detailed in [rules learned #49–#56](references/rules-learned.md)) whenever authoring or reviewing an application — avoiding extra infrastructure tiers (no Redis, RabbitMQ, Kafka, or separate WebSocket cluster):

1. **PostgreSQL (CNPG `-rw` primary + failover-safe read endpoint):** Hot current state, transactional invariants, monotonic feed cursors, and RLS/billing ledgers. On 2-instance clusters, offload strictly read-only anonymous HTTP workloads to CNPG's native `<cluster>-r` Service with bounded per-pod client pools and short `max_lifetime` (`60–120s`), budgeted jointly with `-rw` pooler caps inside `max_connections` and `ALTER DATABASE ... CONNECTION LIMIT` (reserve `type: 'ro'` Poolers for `instances >= 3`, since a 2-instance standby restart drops a read-only Pooler to zero endpoints). Always enable `hot_standby_feedback = on` and `max_standby_streaming_delay`.
2. **Sharded `EventLog.rivet`:** Durable internal event bus (`shards` / `lanes`; add `lanes` only once explicit routing is wired so no empty lanes are polled, and plan a zero-drop cutover watching `consumerLag` when changing shard topology).
3. **`Scheduler.rivet` (thin `<100ms` dispatchers) + Bounded `ActorRuntime.rivet`:** Service-scoped `schedule(...)` callbacks must return in `<100ms` via non-blocking `Workflow.start(...)` into isolated `layout.workers` groups (never inline SQL, heavy CPU/IO work, or blocking `await .run()`). Keep `ActorRuntime.rivet` strictly bounded (low thousands of internal coordinators — never unbounded per-IP, per-user, or external-edge-connection actors, and never 600s ingests inside 30s actor turn leases).
4. **S3 Objects + S3 Tables Iceberg / DuckDB:** Raw payloads, immutable binary assets, and continuous hot-tail cold drainage (>24h) via warm archiver Deployments.
5. **K8s Workload Split & Consolidated Edge:** Warm isolated Deployments for `1m–5m` loops; `JobRuntime.kubernetes` K8s `Job`/`CronJob` strictly for `>=1h` or ad-hoc memory-spiky bursts; consolidated Envoy Gateway + `cert-manager` ingress and the deployment's configured secret store.

- [ ] **Real Wire-Driver Gate:** Any raw SQL, RLS policy, PgBouncer pool-mode change, or JSONB cast MUST be tested against real `postgres.js` + PostgreSQL 17 (not PGlite alone — PGlite misses `postgres.js` OID `3802` JSONB double-encoding). Cast JSONB parameters explicitly via `($N::text)::jsonb` when sending raw SQL.
- [ ] **Shared Service Primitives Gate ("Rule of One"):** New services MUST reuse `@archimancy/mcp` / maintained MCP runtimes (no hand-rolled JSON-RPC servers), `@archimancy/start-agentic` identity, and PgBouncer transaction-mode `set_config(..., true)` + `prepare: false` for tenant RLS context instead of hand-rolling duplicate boilerplate.
- [ ] **Stale-Path Deletion Gate:** Whenever a new primitive or workflow path replaces an older shim, workaround, or fallback, delete the superseded path as soon as the replacement soaks cleanly — never carry dead compatibility layers indefinitely.

## Verify the application, not just the recipe

For a fix, start with the relevant owner regression and original failing public operation, reusing unchanged evidence when applicable. For a refactor, compare inferred dependencies/authority and transaction/effect boundaries, not just return values. A review can recommend a supported migration while identifying the compilation/recovery checks needed before acceptance; it need not execute them to offer advice. Use journeys to exercise admitted actions and eventual results; direct row writes are fixtures only when the test explicitly permits them, never substitute acceptance of the production write path.

Select the smallest environment that answers the question. Deterministic model tests, fake external adapters, compiled artifacts, installed packages and real services establish different facts. Embedded success does not qualify a distributed provider. Source inspection does not prove runtime failure or success; report checks actually run and limits. Do not invent application-wide clocks, `drain()` or scripted-call ledgers because a proposal mentions them—inspect the installed testing surface first.

For a generic correction, retain a domain-neutral owner regression and rerun the original consumer journey after exact artifact adoption. Respect existing resource claims, publication permissions, private-data custody and product-specific operating instructions. Finish a coherent requested slice; do not turn this skill into a release gate or an endless whole-repository cleanup mandate.
