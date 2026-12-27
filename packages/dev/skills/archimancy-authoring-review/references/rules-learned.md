# Rules learned the hard way

Each rule comes from a real application that broke without it. Format: the rule, the mistake it prevents, and what
you'll see if you break it.

## Transactions and model operations

1. **Atomic write-and-read belongs inside `Model.edit`.** Outside an edit, each `insert`/`edit` in a route, workflow task
   or agent tool commits on its own as a durable, idempotent command. A later read sees it; a later throw
   does not undo it. Inside `Model.edit`, participants read your writes and roll back together.
   - Symptom of breaking it: partial writes after a failure, or surprise at "rollback didn't happen".
2. **Every model operation works in every callback context.** Reads (`get`, `find`, `findPage`,
   `require`), `Model.edit`, `Model.insert`, `Model.delete`, `Model.deleteMany` and event emits work in routes, feed
   pages, workflow tasks, agent tools and stream processors, on a model reached directly or through a record passed
   to a helper. `Model.delete`/`deleteMany` always run the model's delete command (its delete `beforeCommit` and
   `deleted` event per row): nested in a feed page's transaction, and outside a `Model.edit` its own durable command
   (an HTTP route has no transaction of its own). Inside a `Model.edit`, delete the edited row with
   `target.delete()`; a feed page's, agent tool's or record's `delete` there refuses
   (`archimancy-model-delete-inside-edit`), so delete other rows after the edit. A refusal outside these rules is a
   framework defect: reproduce it in a minimal program, don't route around it in application code.
3. **Models reached through a captured record are inferred:** `const models = { A, B }` passed into a helper
   that calls `models.A.findPage(...)` is bound, wherever the call's argument holds it: bare, in an object or array
   literal, behind a spread or a branch, or in a local `const` record (`run({ references: models, ...ports })`).
   Module-level arrays, Maps, Sets, class instances and records mixing models with other values are **refused at
   compile time** (`APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED`, naming the expression). Restructure to a
   plain record.
4. **A model must be registered in the app before a feed or handler reaches it.** Import the module that defines it
   (not only the record that mentions it), or compile refuses "reaches a declared relational model … before that
   promoted model is registered". Test fixtures need the same imports as production.
5. **`null` is SQL NULL in every nullable column, jsonb included.** `undefined` (or an omitted property)
   means "leave unchanged / use the default". A required json column stores JSON `null`.
6. **Command policies' reads are granted automatically:** if a `beforeCommit` reads a model through
   `transaction: { models }`, the worker running that command is granted it. If you still see `permission denied for
   table`, that's a framework defect.
7. **Bulk deletes use `Model.deleteMany({ identities })`:** up to 100 rows as one delete command in
   one transaction, with the delete `beforeCommit` and `deleted` event per row and the delete grant. A refused or
   missing row refuses the whole batch. Delete more in bounded batches and continue across runs (a workflow chains
   its runs with `context.continueAsNew(input)`); never one command per row in a loop. It works from every context
   in rule 2, through a record passed to a helper too.
8. **A read followed by an edit of the same row is a read for edit.** In a compiled callback the framework
   knows which models it may write and reads them for edit (exclusive fence up front), so `Model.get(k)` then
   `Model.edit(k)` takes turns instead of deadlocking. That includes `Model.operation` handlers, stream
   processors, and participants a handler writes through `context.models.<Name>`. Only a write the compiler cannot
   see (a helper given the whole `context`) needs `get(ref, { forEdit: true })`. An undeclared upgrade (a shared read, or a child
   write's foreign-key fence, then an edit of that row) is refused every time with `archimancy-command-fence-upgrade`.
9. **`resync()` resumes a running generation; `resync({ restart: true })` starts a fresh one.** The
   result's `reset.reason` says which: `'requested'` (new), `'resumed'` (continued a running one) or `'restarted'`
   (replaced it). When your selection changed mid-resync, restart instead of calling `resync()` twice.
10. **A resync request is bounded; the next poll continues it.** One `.resync()` (or a poll that
   continues a resync) handles at most `resync.maximumPages` snapshot pages (default 100) or `resync.maximumDuration`
   (default 120s), then returns `phase: 'resyncing'` with `pages`, `handled` and `resyncCursor`. Pages commit
   separately, and a scheduled poll may run pages of the same generation concurrently, so judge completeness by
   `phase: 'polling'` and the generation's result, not one call's or runner's count. Each committed page writes one
   `archimancy.feed.page` log line (pages, rows, handled, ms).
9a. **A source reset holds the feed unless the feed declares `resync.automatic`.** By default `{ reset }` from
   `poll.fetch` keeps the cursor, stops polling and reports `resetRequired` until an operator's `resync()`. A feed that
   must stay current without a human declares `resync: { automatic: { backoff, budget } }` (or `automatic: true`):
   the framework starts that resync itself, retries a failed attempt from the snapshot cursor after a backoff, counts
   every attempt and every repeated reset against one budget window, and holds for an operator when it is spent. Never
   write your own resync-on-reset loop, retry timer or schedule that calls `resync()`; declare it. Treat the source's
   cursor as a durable position and never give it a time limit. Clean up after a resync with `resync.retire` (bounded
   steps on later polls), not a schedule, sweep table or item kind of your own; split a feed with `poll.startFrom`.
   - Symptom of breaking it: a feed loops through full re-deliveries, a product keeps its own sweep or resync loop,
     or a routine retention gap freezes a catalog that should recover by itself.

## HTTP, gateways and agent tools

11. **Every query a client reads must be on the public gateway's list** (for example `src/public-gateway.ts`). A query that
    exists but isn't listed answers 404 "Unknown application query". Add a test that every query your harness or UI
    reads is served.
12. **`application.query` handles can't be MCP tools yet;** only function-shaped model views can. Expose a view or
    wait for the framework fix; don't invent a parallel MCP registry.
13. **Write-transaction routes and feeds have no outer transaction around the whole callback.** Don't hold external
    calls inside an assumed transaction.

12a. **Group workloads in a production profile's layout, not in source.** Keep authored
    `worker.group`s, processors and gateways fine-grained and add `profile.defaults({ layout })` to a
    `<name>-production` profile; give every later group a reason and note. Put anonymous public reads in an `http`
    gateway partition with reason `authority` so their role cannot touch private tables.
    - Symptom of breaking it: a source edit to merge groups slows Local edit-to-response, or the anonymous read path's
      role can read and write private tables.

## Compiler and callback capture

14. **Callback capture resolves standard globals** (`performance`, `structuredClone`, `queueMicrotask`, …). A capture error names only the identifier no module declares (and the captured name
    that reached it); declare it at module scope.
15. **Compiled output is byte-identical across fresh roots.** Never embed absolute paths, run names
    or timestamps in anything that feeds a digest.

## Tests

16. **Framework regressions go through the real compiler and the generated artifact,** never a hand-assembled worker
    or store. Tests that supply models directly skip inference and hide real failures.
17. **Application tests should call the app's own compiled handlers.** If a handler can't start outside the full
    Local stack, record it as a framework gap rather than copying the handler into a fixture (the copy hid a real
    gateway bug).
18. **Make every phase of an end-to-end test a separate test case** so one failure doesn't hide the rest.

## Patterns and hazards

19. **Pick the right mutation boundary with the 4-way decision tree:**

    | Need | Use | Key contract / guardrails |
    | --- | --- | --- |
    | Single-row patch with pre-patch validation | `Model.update` | Runs pre-patch `beforeCommit` hooks; no manual RMW lock required. |
    | Row-locked read-modify-write across sibling participants | `Model.edit` | Acquires `FOR UPDATE` on the target row and rolls back sibling writes together. **Never hold `FOR UPDATE` across remote cross-process writes or external calls** (risk of lock starvation/deadlock). |
    | Idempotent domain operation with typed refusals and retained receipt | `Model.operation` | Persists the operation record, enforces generation fences, computes configurable `requestDigest`, and replays the original outcome safely. |
    | External 1-round-trip typed command receipt (create-or-mutate with sibling facades) | `app.command` | Supports `missing: 'allow'`, `initialize` context, and writable sibling facades in a single admitted round-trip. |

    - Symptom of breaking it: lock timeouts from remote calls inside `Model.edit`, hand-written digest/receipt tables duplicating `Model.operation`, or multi-round-trip route glue duplicating `app.command`.

20. **Know the exact registration difference between direct `application.model(...)` and `module({ schema })`:**
    - `application.model(table, ...)` mutates the application graph in place, requires the 4th-arg `{ name, access: 'required' }` metadata on `model(...)` (and inherits `revision: false` automatically), and registers the model under its **SQL table name**.
    - `module(name, { schema: { PascalName } }, setup)` registers the model under **`PascalName`** and **must** return `PascalName` on the module's exported object.
    - Symptom of breaking it: "unknown model" or unregistered-model compile refusals because the caller imported the SQL name when a module registered `PascalName` (or forgot to return `PascalName`).

21. **Avoid optional-chaining env ternaries inside `application.workflow(...)` callbacks:**
    - Expressions such as `process.env.X?.trim()` inside a workflow callback can hoist an unguarded property access to compile/discovery time. Read environment or config values in module-scope helpers or pass them through typed config slots instead.
    - Symptom of breaking it: discovery-time TypeError or unexpected capture failure when compiling workflows.

22. **Keep Drizzle `*-schema.ts` strictly declarative and harden table-drop migrations:**
    - Never import ESM-only workspace runtime packages from `*-schema.ts` files: `drizzle-kit` loads schemas under CommonJS and throws `ERR_PACKAGE_PATH_NOT_EXPORTED`.
    - In SQL migrations that drop tables or columns, always use `DROP CONSTRAINT IF EXISTS` before dropping referenced objects so re-runs and partial-state environments do not abort.

23. **Actors: use direct transactional `Workflow.start(...)` and static cross-file `Actor.on.<member>` imports:**
    - Inside an actor turn, call `Workflow.start(...)` directly rather than building an intermediate event + stream + processor bridge.
    - When splitting `Actor.on.<member>` handlers across files, bind them through static named, default, re-export, or namespace imports — never dynamic expressions or computed lookups.
    - Symptom of breaking it: unnecessary stream latency/boilerplate, or compile-time refusal to resolve cross-file actor handler bindings.

24. **Fold diacritics portably without PostgreSQL extensions:**
    - Prefer core PostgreSQL 13+ Unicode normalization (`normalize(col, NFD)` with combining-mark stripping via `regexp_replace(..., '[\u0300-\u036f]', '', 'g')`) over `CREATE EXTENSION unaccent`.
    - Symptom of breaking it: migration or query failures in PGlite, restricted Local roles, or CloudNativePG clusters where superuser `CREATE EXTENSION` is disallowed.

25. **Author browser-safe maintained components as 2-tier `./client` + `./ui` packages:**
    - Keep `./client` strictly browser-safe and headless (typed fetch client, state controllers, TanStack Query key/option factories, pre-submit validators) and `./ui` token-themed with dual CSS custom-property fallbacks (supporting both `--bg`/`--surface`/`--ink`/`--line`/`--accent` and `--background`/`--card`/`--foreground`/`--border`/`--primary` hosts) plus consumer slot props.
    - Register every browser subpath in `scripts/check-browser-entry-imports.mjs`, type injected `fetch` as `(...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>` (avoids Bun's `typeof fetch` `preconnect` TS2741 error in consumer tests), apply `fontVariantNumeric: 'tabular-nums'` + monospace font to all numeric figures, and render accessible icon/glyph + text on every status badge (never color alone) with `:focus-visible` outlines.

26. **Know when NOT to force-fit a generic journal or primitive:**
    - Use `PostgresHttpEffectJournalStore.executeOperationInTransaction` (`@archimancy/archimancy/http-effect-runtime`) when durable outbound HTTP or companion operation journaling matches the lifecycle.
    - Keep genuinely domain-specific multi-table advisory-lock state machines or append-only cursor stores as explicit domain code rather than weakening transactional invariants to squeeze them into a generic journal.

27. **Use `ArchimancyTanStackAgent` structured output directly:**
    - `ArchimancyTanStackAgent` (`@archimancy/ai-tanstack`) natively adapts ArkType `.narrow(...)` schemas and sanitizes strict provider JSON Schema keywords — do not maintain a per-app schema-sanitizing wrapper around it.

## Performance, scaling, and cost hygiene

28. **Never call `findAll` inside per-row loops, feed handlers, or reconciliation sweeps:**
    - On bulk catalogs (`10k–100k+` rows), calling `findAll(...)` per incoming record turns ingestion into an $O(N^2)$ Postgres storm (`100M+` queries).
    - Always resolve hot foreign/identity lookups via indexed `find({ where: { ... } })` backed by an explicit Drizzle B-tree or partial index (for example, a denormalized `primary_identity` or `identifier` column), iterate large tables via streaming `forEachPage(...)`, and memoize page-scoped lookup maps (`pageModels(...)`) instead of re-fetching inside inner loops.
    - Symptom of breaking it: feed sync or record linking crawls or times out once row counts pass a few thousand.

29. **Never poll full JSONB/document blobs in `/ready`, health checks, or periodic control loops:**
    - Polling `SELECT document ...` across historical revisions in a 5-second probe or tool-list loop across multiple pods generates terabytes of database and cross-AZ network egress (and OOM/restart churn from repeated `structuredClone` of megabyte payloads).
    - Poll only lightweight `(revision, digest, state)` headers (`~250 B`), cache deep-frozen immutable snapshots in memory with in-flight deduplication, and fetch a single document row via `get(key, revision)` only when `(revision, digest)` changes.
    - Symptom of breaking it: unexplained gigabytes/terabytes of Postgres network TX, cross-AZ data-transfer spikes, and repeated pod restarts on MCP/API servers.

30. **Keep workflow `worker.group` parent→child call graphs strictly acyclic:**
    - When a parent workflow occupies a bounded `durableSlots` slot and awaits a child workflow (`context.child(...)`) running on the **same** `worker.group` (or in a cycle `group A → group B → group A`), concurrent parent runs fill all slots and permanently deadlock the child runs.
    - Separate orchestrator, mid-tier, and leaf workflows into an acyclic DAG of `worker.group`s (preserving isolation boundaries for untrusted egress, browser, or secret/WIF workloads), and verify the call graph stays acyclic after `profile.defaults({ layout: { workers } })` grouping.
    - Symptom of breaking it: workflow runs stay `running` indefinitely with `0` completions and stale-run reclamation loops.

31. **Keep deployable workload counts tight — consolidate streams, HTTP servers, and inferred query receivers:**
    - Every Deployment adds a pod, a container build, a PostgreSQL connection pool, readiness probes, and cross-AZ surface area. Cohesive routes with the same authority/egress envelope should share an `application.http(...)` server; compatible stream processors should be grouped via `layout.streams`; and if multiple HTTP servers read queries, verify generated `*-http-query-receiver` Deployments (or route them through a single internal query gateway) so each HTTP server's `workingSetMiB` is not cloned onto an extra receiver pod.
    - For multi-AZ production clusters, rely on `trafficDistribution: 'PreferClose'` (supported on Kubernetes 1.31–1.35 and aliased to `PreferSameZone` in 1.34+) on internal ClusterIP Services so AZs stay local unless failover is needed; for staging, pin compute pools to a single AZ with spot-only Karpenter pools.
    - Symptom of breaking it: 40–60+ pods for a single app, slow deploys, high idle Postgres connections, and unnecessary EC2 / cross-AZ transfer bills.

32. **Decouple recovery scan windows from per-sweep mutation limits, and stream large external bulk payloads:**
    - In backfill or retry sweeps (`requeuePending...`), never tie `maxScanPages` to `maxRows` mutated per sweep — once the table exceeds `maxRows` healthy rows, stuck rows deeper in the table become permanently unreachable. Scan with a generous `maxScanPages` (or an indexed partial `WHERE` predicate for pending rows) while keeping mutated rows bounded per sweep.
    - For bulk external JSON feeds (`10–500 MB`), stream and parse records incrementally in bounded batches (`maxRecordsPerBatch`, `maxBatchBytes`) with `ETag`/`If-Modified-Since` and fail-closed `401`/`403`/`429`/anti-bot checks — never `await response.json()` whole dumps into a small pod's heap.
    - Symptom of breaking it: silent backfill stalls past row 500, or `OOMKilled` (`exitCode 137`) during bulk catalog refreshes.

33. **Never pass `credentials: 'omit'` on same-origin browser API/query clients:**
    - Per the Fetch spec, `credentials: 'omit'` strips both same-origin cookies and `Authorization: Basic ...` headers. On staging or private deployments behind a CloudFront preview gate (cookie or HTTP Basic Auth), every client-side `fetch` will fail with `403`/`401` even when page navigation succeeds.
    - Use `credentials: 'same-origin'` for same-origin browser query, command, and analytics clients (keeping `credentials: 'omit'` strictly for untrusted third-party/external fetches).
    - Symptom of breaking it: SSR pages load `200`, Playwright with injected custom headers passes, yet every interactive browser query fails with `403` or `401`.

34. **Write one unit of business work as one `Model.edit`, not one command per field or child row:**
    - A top-level command writes an inbox row, an admission, a result with a model snapshot, history, outbox and stream rows. Creates and updates nested inside one `Model.edit` write their rows, history and events but share the edit's one inbox row and result, roll back together and replay together.
    - Group the writes for one incoming record (or one page of them) under one edit; dispatch one workflow run per batch, not per item, when the per-item run adds nothing but a queue round trip.
    - Symptom of breaking it: megabytes of PostgreSQL WAL per ingested record, most of it framework bookkeeping, and workflow-engine queue churn about as large.

35. **Never `Promise.all` concurrent native-model writes inside a single transaction:**
    - Native-model transactions create one owning recording clock per transaction and retire it on completion of the first write. Concurrent `Promise.all` is safe for read-only prefetching, but `insert`, `edit`, `update`, and `delete` inside one transaction must execute strictly sequentially.
    - Symptom of breaking it: `archimancy-recording-clock-expired` failures during batch feed delivery or multi-row reconciliation.

36. **Keep workflow `idempotencyKey`s 100% replay-invariant — never hash wall-clock timestamps:**
    - Never pass raw `Date.now()`, `new Date()`, or non-invariant timestamps (`startedAt`) into `context.child(..., { idempotencyKey })`. Key child workflows strictly on replay-invariant identifiers (`context.invocationId`, entity/binding ID, generation, attempt index) and use durable `await context.now()` for workflow time.
    - Symptom of breaking it: silent infinite child-workflow respawn loops on every replay wake (hundreds of duplicate external fetches with zero progress).

37. **Separate hot interactive/market lanes from bulk backfills, and shard by natural entity key:**
    - Never put real-time user/market events and high-volume bulk catalog backfills (or unchanged no-op heartbeats) on a single FIFO queue or behind a single domain-wide PostgreSQL frontier lock when only per-entity version monotonicity is required. Use separate feeds/lanes (`EventLog.rivet({ shards, lanes })` or filtered delivery queries with `includeUnchanged: false`), shard by `hash(subjectId) % K`, and prefetch/cache participant verification reads before entering any exclusive lock.
    - Symptom of breaking it: live updates stalled hours behind bulk imports, multi-second lock convoys stretching concurrent runs to 30–60m, and unbounded event-table bloat.

38. **Keep worker memory $O(\text{batch})$ or $O(\text{single partition})$, and isolate native media pools in `profile.defaults({ layout })`:**
    - Never load an entire multi-category catalog into one monolithic in-process JS `Map` inside a shared worker pod. Bound caches by partition count and row budget with pre-allocation eviction, group work by partition before scanning (zero LRU thrashing), isolate native image/media workers into their own `layout.workers` group (`reason: 'runtime'`), and never let `{ remaining: true }` widen a group's authored `taskSlots` cap (`LAYOUT_WORKER_SLOT_CAP_WIDENED`). Back every hot worker path with a fast synthetic 10× scale test (`50k+` rows).
    - Symptom of breaking it: repeated V8 heap OOM crashes (`exitCode 137`) once catalog size grows past ~20k–40k rows.

39. **Keep process-wide single-flight guards and shared cache scopes in imported library modules:**
    - Declare process-wide single-flight guards, semaphores, and explicit cache-scope keys in imported library modules rather than workflow handler files, and verify cache reuse across fresh task invocations.
    - Symptom of breaking it: overlapping scheduled or retried workflow runs all execute in parallel with 0% cache hit rate, multiplying peak heap by N.

40. **Precompute read-heavy rollups instead of running multi-CTE joins on live page loads:**
    - Unfiltered summary views, rollups, and aggregate counts should serve via `<5ms` primary-key lookups against compact precomputed rollup tables refreshed incrementally in background workflows; reserve dynamic SQL for requests with active user filter chips. Guard query plans with `EXPLAIN` (no nested loops over `>5k` outer rows, no seq scans on `>10k` tables, `<=10` SQL round-trips per page).
    - Symptom of breaking it: intermittent `503 query_budget_exceeded` under parallel browse loads or cold pod caches.

41. **Keep scheduled feed/workflow `maximumDuration` below the scheduler action timeout, and diff-skip unchanged entries in batch reconcilers:**
    - Set feed `poll.maximumDuration` and `resync.maximumDuration` safely below the scheduler's `60s` action timeout (e.g. `45s`) so bursts finish cleanly without overlapping behind `FOR UPDATE` cursor locks or stranding pooler backends in `ClientRead`. In multi-entity manifest/config reconcilers, batch-read existing state and diff-skip unchanged entries in memory (`<1ms`) so runs finish in seconds rather than expiring caller authorization tokens mid-run.
    - Symptom of breaking it: `action_timed_out` storms, multi-hour orphaned `ClientRead` database sessions, or mid-workflow durable-authorization denials.

42. **Never poll `pg_try_advisory_xact_lock` in a retry loop for exclusive preparation locks:**
    - Continuous overlapping `ShareLock` readers starve non-blocking try-locks indefinitely. Elect a single writer with `pg_try_advisory_xact_lock` on a dedicated preparation key, then have only that elected writer enter PostgreSQL's FIFO wait queue via blocking `pg_advisory_xact_lock` bounded by transaction-local `SET LOCAL lock_timeout`.
    - Symptom of breaking it: `APPLICATION_AUTHORITY_PREPARATION_TIMEOUT` during live deployments under steady traffic.

43. **Preserve lossless 64-bit `bigint` precision for external IDs and use per-attempt nonces on write-once object storage:**
    - Standard `JSON.parse` silently float64-rounds 64-bit integer IDs above `Number.MAX_SAFE_INTEGER` (such as Iceberg / S3 Tables snapshot IDs created by cloud compaction), causing deterministic `409` commit conflicts. Parse/serialize 64-bit IDs losslessly as `bigint`, reuse already-uploaded data files across `409` retries, and include a unique per-attempt nonce in write-once (`If-None-Match: *`) object keys.
    - Symptom of breaking it: cold-tier archival stalls permanently with `409` commit conflicts followed by `HTTP 412 PreconditionFailed` after the first background compaction.

44. **Never execute `CREATE TABLE IF NOT EXISTS ... PARTITION OF` or unguarded partition DDL without prior catalog checks and a short `lock_timeout`:**
    - PostgreSQL acquires `AccessExclusiveLock` on the parent and `_default` partition *before* evaluating `IF NOT EXISTS` or checking range overlap. Always check `to_regclass(...) IS NULL`, skip already-covered/expired ranges via `pg_inherits`/`pg_class`, and bound every partition `CREATE`, `ATTACH`, or `DROP` DDL with a short transaction-local `lock_timeout` (e.g. `2000ms`) catching `lock_not_available` so maintenance never stalls live queries or starves deploy-time locks.
    - Symptom of breaking it: periodic 1–3 minute cluster-wide query stalls on `*_default`, deadlocks (`40P01`), and `APPLICATION_CATALOG_PREPARATION_TIMEOUT` during live deployments.

45. **Use bounded time-first keyset-cursor sweeps instead of correlated `NOT EXISTS` or full-table scans in retention and archival jobs:**
    - On large unpartitioned tables (such as audit or append-only logs), scanning by `(pk, occurred_at)` or checking correlated `NOT EXISTS` across millions of rows pegs PostgreSQL CPU at 100%. Pair a composite `(occurred_at, pk...)` B-tree index with a time-first keyset cursor `(occurred_at, pk...) > ($ts, $pk...) ORDER BY occurred_at ASC, pk ASC LIMIT $batch`.
    - Symptom of breaking it: periodic 100% PostgreSQL CPU spikes and archival timeouts as audit/log tables grow past a few hundred thousand rows.

46. **Declare explicit schedule `overlap` and `maxRunAge`, and keep feed handlers strictly ingest-only:**
    - Every recurring schedule should explicitly choose its `overlap` policy (for example `'skip'` for maintenance sweeps) and a bounded `maxRunAge` so stalled or slow runs cannot pile up concurrently. Keep feed handlers limited to idempotent ingest and cursor advancement — delegate heavy enrichment, media processing, or external API fan-out to durable background workflows.
    - Symptom of breaking it: runaway concurrent schedule stampedes, stuck feed cursors, and pool exhaustion during upstream slowdowns.

47. **Batch durable workflows instead of per-item child-workflow fan-out loops:**
    - Spawning one durable child workflow per row inside a loop over hundreds or thousands of records multiplies engine queue writes, WAL volume, and cold-store churn by the item count. Process chunks (`50–500` items) inside one durable workflow step with bounded per-chunk idempotency keys, reserving child workflows for genuinely independent failure/isolation boundaries.
    - Symptom of breaking it: thousands of queued child workflow runs, storage engine request-rate spikes, and hours-long backlog drains.

48. **Strictly separate authoritative `404` not-found responses from transient outage retry states in SSR loaders:**
    - Never collapse upstream timeouts, `503` overload errors, or network failures into `null` / HTTP `404`. Return `404` only when the backing query authoritatively proves absence; propagate transient infrastructure failures as `503` / retryable error states so caches, search crawlers, and clients never mistake an outage for a deleted resource.
    - Symptom of breaking it: valid pages intermittently return cached `404`s during rolling restarts or transient backend blips.

49. **Keep service-scoped `schedule(...)` handlers strictly `<100ms` thin dispatchers (`Workflow.start(...)`) — isolate heavy loops in named `layout.workers` groups:**
    - Never run inline SQL, media processing, or blocking `await Workflow.run(...)` inside service-scoped `schedule(...)` callbacks on `schedule-control`. Dispatch via `Workflow.start(...)` to an isolated `layout.workers` group (every non-first `layout.workers` group requires `reason` and a concise `note`; `{ name: 'rollups', members: ['app-rollups'] }` emits unprefixed Deployment `rollups` + Rivet pool `workflows-rollups`, and workflows must declare `worker: { group: 'app-rollups' }` matching `members`).
    - Respect three compile-time workflow boundaries: (a) workflows cannot capture `Feed` handles (`APPLICATION_FEED_CAPTURE_UNBOUND`) — write directly via model authority instead of `Feed.deliver(...)` where feed serialization isn't required; (b) every query `.snapshot()` called inside a workflow must be exposed on exactly one generated internal gateway with explicit `serviceIdentity` read grants; (c) direct child workflow chaining inside a workflow must use `await Child.run(...)` (not child `.start(...)`).
    - Low-frequency `authority: { runAs: 'principal' }` dynamic schedules stay inline because workflows bind static `serviceIdentity`.
    - Symptom of breaking it: `schedule-control` V8 heap OOMs, `60s`/`90s` action timeouts, or compile-time refusals.

50. **Never assume raw `pg_advisory_lock` inside workflows or over PgBouncer transaction pooling — use `taskSlots: 1`, an in-process guard, or a model-backed TTL lease:**
    - Workflows do not expose raw Postgres connections, and CNPG `-rw` pools run PgBouncer in transaction pooling mode where session-level advisory locks leak or fail across pooled backends. Serialize single-flight rollup/reconcile workflows via `replicas: 1, taskSlots: 1` (or `taskSlots: 2` + an imported in-process single-flight guard), or use a model-backed TTL lease row via `Model.edit(...)` when multi-replica serialization is required.
    - Symptom of breaking it: overlapping concurrent runs or leaked session locks under PgBouncer transaction pooling.

51. **Keep `ActorRuntime.rivet` strictly bounded in actor count, turn duration, and SQLite receipt growth:**
    - Use `ActorRuntime.rivet` only for bounded internal coordinators (low thousands of actors, `<30s` fenced turns). Avoid high-cardinality per-IP, per-user, external edge WebSocket, or 600s batch-ingest actors on a single-node Rivet engine.
    - Do not depend on unsupported Rivet WebSockets / `c.broadcast` (`provider-guarantees.ts` marks `realtimeConnections`/`realtimeBroadcast` `unsupported` on `rivet-actors`).
    - Guard every additive SQLite `onMigrate` column with `PRAGMA table_info(...)` (runs on every wake) and bound receipt tables with TTL/row-cap pruning while preserving rows referenced by unacknowledged outbox entries.
    - Symptom of breaking it: unbounded EBS PVC growth, 100% CPU wake/write storms, 30s turn-lease expirations, or repeated `duplicate column name` wake crashes.

52. **Respect CloudNativePG's real `Pooler` CRD (`rw` | `ro` only) and budget direct + pooled connections jointly:**
    - Upstream CloudNativePG `Pooler` (`postgresql.cnpg.io/v1`) ONLY supports `spec.type: 'rw'` and `spec.type: 'ro'` (`type: 'r'` fails K8s admission regardless of third-party TypeScript typings). On a 2-instance cluster (`1` primary + `1` standby), a `type: 'ro'` Pooler drops to `0` endpoints during any standby restart.
    - On 2-instance clusters, offload strictly read-only workloads to CNPG's native `<cluster>-r` Service with bounded per-pod client pools and short configurable client `max_lifetime` (`60–120s`) so connections rebalance after standby recovery; reserve `type: 'ro'` Poolers strictly for `instances >= 3`. Always set `hot_standby_feedback = on` and `max_standby_streaming_delay`.
    - `databaseOverrides.maxDbConnections` is **per PgBouncer pooler instance** (`instances × maxDbConnections`), while direct `<cluster>-r` client caps (`maxReplicas × perPodMax`) are not multiplied by pooler instances — budget their sum inside `max_connections` and `ALTER DATABASE ... CONNECTION LIMIT`.
    - Symptom of breaking it: K8s admission failures, read outages during standby restarts, `conflict with recovery` errors, or `FATAL: too many connections for database`.

53. **Use warm Deployments for `1m–5m` loops and `JobRuntime.kubernetes` strictly for `>=1h` or ad-hoc memory-spiky bursts:**
    - High-frequency (`1m–5m`) archivers, rollup workers, and hubs belong on warm isolated Deployments (zero pod cold-start or Spot churn). Reserve `JobRuntime.kubernetes` K8s `Job`/`CronJob` strictly for infrequent (`>=1h` or ad-hoc) memory-spiky jobs (media collage builds, bulk backfills, index rebuilds, archive sweeps) that reclaim 100% RAM on exit.
    - Symptom of breaking it: constant kubelet/Spot pod-creation thrash for frequent loops or permanently oversized steady-state RAM for rare bursty jobs.

54. **Avoid loading-state flashes on `stale` refetches and bound live subscription counts:**
    - Configure `staleTimeMs` on `ArchimancyProvider` / `ApplicationQueryClient` so static or semi-static catalog, browse, detail, and historical views stay fresh after SSR hydration without unnecessary mount-time refetches or loading flashes. Bound live `/multiplex` SSE subscription counts strictly to active live feeds/drawers and in-flight operation progress.
    - Symptom of breaking it: signed-in page flashes, redundant background `/snapshot` storms, and unnecessary query-gateway CPU/DB load.

55. **Use safe live-DB evolution rules for partitioned outbox/event tables and sharded `EventLog.rivet` cutovers:**
    - Never assume an index helper that skips existing `relname`s will rebuild a changed partial-index predicate on a live database — create a new index name and drop the superseded index explicitly.
    - Never join `outbox.created_at` (Postgres `now()`) to `stream.recorded_at` (JS timestamp) with exact equality; use a bounded time window (`±1 hour`) so daily partition pruning succeeds across clock skew and UTC midnight.
    - Never enable unrouted `EventLog.rivet` lanes (empty lanes waste continuous polling RPCs), and plan a zero-drop cutover (draining legacy streams until `consumerLag === 0`) when changing shard topology so zero messages are orphaned.
    - Symptom of breaking it: silent full-partition scans on upgraded live databases, dropped envelopes across UTC midnight, or orphaned legacy stream events during rolling updates.

56. **Enforce the "Rule of One" on shared edge, secrets, and product runtimes — and delete superseded paths immediately after soak:**
    - Consolidate public domains onto a single shared NLB + Envoy Gateway + `cert-manager` + CrowdSec (scoping Proxy Protocol v2 via `ClientTrafficPolicy` `sectionName` strictly to HTTPS `443` and keeping mTLS `TLSRoute` `8443` on a separate listener/target group without PROXY v2) and SSM Parameter Store (watch the 4 KB SSM Standard cap on RSA certs — prefer ECDSA P-256 or pure in-cluster `cert-manager`).
    - Never hand-roll duplicate MCP JSON-RPC servers, HTTP/SSRF/robots engines, or in-memory `Map` rate limiters when maintained platform packages exist, and always remove temporary shims, dead fallbacks, and retired workflows once the replacement path soaks cleanly.
    - Symptom of breaking it: fragmented security posture, unnecessary per-app ELB/Secrets Manager costs, and bloated code/container footprints.
