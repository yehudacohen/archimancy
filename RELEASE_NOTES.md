<!-- New entries go directly under this line, newest first, as list items ("- " then the text, continuation lines indented two spaces) with no blank line between them. Git merges this file with merge=union (see .gitattributes), so two branches that each add an entry keep both, and list items stay separate entries where plain paragraphs would run together. -->

## v0.1.28

- Updated `@archimancy/compiler` to partition and evaluate
  `ARCHIMANCY_SCOPE_S<12HEX>__`-prefixed member environment variables
  (matching `runApplicationStreamProcessorGroup`'s `{ ...shared, ...scoped }`
  worker-thread environment) when projecting `workflowShards`
  (`ARCHIMANCY_RIVET_WORKFLOW_SHARDS`) and `workflowRetention`
  (`ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS` and
  `ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS`). Per-scope
  `${scopePrefix}<VAR>` entries are now projected strictly onto matching Rivet
  workflow members without leaking across sibling Hatchet or plain scopes;
  explicit scoped and unscoped overrides are preserved; `initContainers` stay
  skipped; and unset/`0` `workflowShards` and unset `workflowRetention`
  manifests remain byte-identical (#270).
- Upgrade note: applications that already configure `workflowRetention` will
  now project `ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS` and
  `ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS` onto grouped Rivet
  `stream-processor` members on the next deploy, updating those Deployments'
  environment variables and member workflow retention behavior. Verify the
  updated manifests and retention behavior in staging before rolling out to
  production (#270).

## v0.1.27

- Added optional declarative `workflowShards?: number` to
  `ApplicationEksProductSpec` (`@archimancy/deployment-compiler`) and
  `ApplicationEksProductBindings` (`@archimancy/deployment-contract`),
  mirroring `workflowRetention`. Leaving `workflowShards` unset (`undefined`)
  or `0` keeps sharding disabled with byte-identical EKS manifests; safe
  integers `1..100` uniformly project `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` onto
  every non-init EKS workload container that instantiates a direct Rivet
  workflow host, client, or routing runtime (`workflow-worker` default and
  split pools, Rivet-backed `managed-model-operator`, Rivet-workflow
  `command-processor`/`reactive-worker`, and split-pool `schedule-control`),
  while preserving explicit per-container overrides and excluding Hatchet,
  gateway-only, and non-Rivet workloads (#267).
- Failed closed at plan and compile time with
  `PRODUCT_WORKFLOW_SHARDS_INVALID` on invalid `workflowShards` values
  (`< 0`, `> 100`, non-integer, `NaN`, or non-number), and enforced strict
  `1..100` validation in `readApplicationEksProductBindings` (#267).
- Documented operational stability and drain caveats directly on
  `workflowShards` in both `ApplicationEksProductSpec` and
  `ApplicationEksProductBindings`: keep shard count `K` stable across active
  retention windows and drain before resizing; during mixed-fleet enabling
  rollouts, a key admitted by a sharded pod can re-run on a not-yet-sharded
  legacy pod and separate legacy and shard slot pools can transiently double
  effective concurrency; drain past the idempotency and replay window before
  disabling after keyed sharded traffic (in-flight `ws<NN>_` runs remain
  observable, signallable, and cancellable, while legacy starters do not probe
  shard `wf_idempotency` tables) (#268).

## v0.1.26

- Added opt-in fixed-`K` sharded Rivet workflow execution via
  `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` (`1..100`, default off) and
  `workflowSharding?: { shards: number }` with `O(1)` dual-routing (`ws<NN>_`
  run identifiers vs legacy per-run actors), constant-bind-parameter
  `json_each(?)` busy-timer exclusion, composite `(contract, idem_key)`
  idempotency scoping, cross-shard `retainUntilMs` retention floors, legacy
  idempotency probing and crash-healing with a key-expiry retention floor,
  shard-hit `providerAdmission` alias repair, cold-start handle coalescing,
  orphan-wakeup and SQL compaction ordering fixes, and 100-run soak and
  compaction test coverage (#259, #260, #261, #262, #263).
- Operational caveat for sharded workflows: keep
  `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` (`K`) stable across active retention
  windows unless draining first, because changing `K` remaps idempotency keys,
  admission lookups, and signal waiters across shards. During an enabling
  rollout with a mixed sharded and legacy fleet, a key admitted by a sharded
  pod can run again if replayed onto a not-yet-sharded legacy pod, and
  separate legacy and sharded slot pools can transiently double effective
  concurrency limits during drain. Disabling
  `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` preserves `observe`, `signal`, and
  `cancel` on in-flight `ws<NN>_` runs, but legacy starters do not probe
  shard `wf_idempotency` tables, so drain past the idempotency and replay
  window before disabling after keyed sharded traffic (#262, #263).
- Added compile-time JSON Schema validation for workflow, task, saga, and
  declared-error contracts in `workflowContract()` (`@archimancy/compiler`),
  failing closed during `archimancy check` and compilation with
  `WORKFLOW_STEP_SCHEMA_UNSUPPORTED` (now tracked under
  `workspace:cross-package`) instead of failing later at runtime (#264).
- Updated `PostgresApplicationAuthorityRepository.snapshot()` to read
  `(revision, position, records)` in a single atomic CTE, cleared any
  per-request PostgreSQL query cancel signal around shared authority
  preparation so a client disconnect cannot fail concurrent waiters, removed
  the duplicate proxy-level `authorityPrepared` cache in generated HTTP
  servers, and bound `httpAuthPhaseScope` directly via `AsyncLocalStorage`
  (#258, #265).

## v0.1.25

- Eliminated app-wide `pg_advisory_xact_lock_shared` and
  `pg_advisory_xact_lock` convoys on hot read-only query admission
  (`admitPrincipal`, including declared `roleBootstraps` fast paths) and
  read-only authorization (`authorize`, `revalidate`, `roleAssignmentsForIdentity`,
  `grantedRolesForIdentity`), executing lock-free reads under
  `REPEATABLE READ READ ONLY` on read-only runtimes and default `READ COMMITTED`
  on writable runtimes (#256).
- Preserved `authorization.allowed` and `authorization.denied` audit
  persistence by default via lock-free post-snapshot `appendAudit()`
  (`INSERT ... ON CONFLICT DO NOTHING`, zero advisory lock and zero revision-row
  initialization), kept atomic write transactions for mutations, commands,
  workflows, and bounded-use grants, and kept `repository.transaction(...)`
  isolation fallback for repositories without `readOnlyTransaction` (#256).
- Replaced blocking app-wide exclusive advisory locks in grant-backfill
  reference pruning (`pruneReferences`) and detached command-bookkeeping
  partition finalization (`archimancy_finalize_detached_bookkeeping_partition`)
  with non-blocking cleanup-scoped `pg_try_advisory_xact_lock` locks (#256).
- Added structured `archimancy-query-phase-aborted` and
  `archimancy-query-phase-slow` (`>= 1,000ms`) diagnostics and read-only-scoped
  PostgreSQL query cancellation across query gateways (`snapshot`, `subscribe`,
  `invokeAnonymous`) and compiled HTTP admission and read-only authorization
  phases without cancelling mutation writes, outbox inserts, reservation
  releases, or post-mutation outcome recording on client disconnect (#256).

## v0.1.24

- Isolated Rivet event-log shard batch failures with `Promise.allSettled` and
  partial acknowledgements so one stalled shard cannot head-of-line-block
  healthy shards, kept `applicationEventStream` shards warm
  (`sleepTimeout: 3_600_000`), and retried stale unpublished command outbox rows
  older than 3 seconds (#241).
- Drained workflow child cancellations asynchronously from `cancel()` with a
  durable pre-return `drainCancelledChildren` safety-net alarm, non-blocking
  `notifyChildDone`, a configurable partial-ack symbol descriptor, and
  progress-based cancel-drain retry resets so large child fan-outs finish
  draining reliably (#242, #249).
- Moved `beforeAttempt` health preflight probes inside
  `startRivetRegistryWithBackoff`'s retry loop so transient `503` or timeout
  probes back off and retry without spawning native registries (#243).
- Scoped `observePostgresOutboxLag` held counts and `skipScanSql` refused
  floors per partition using `LATERAL` index seeks to avoid full-backlog and
  global refused-partition scans when refused rows exist (#244).
- Cached per-transaction read budget timeouts and per-client `pg_settings`
  probes via `WeakMap` (re-applying timeouts whenever a wider budget follows a
  tighter read on the same transaction), hoisted feed model read clients, and
  split `pruneFeedRetentionBatched` `OR` predicates into single-range
  index-friendly deletes (#245).
- Served `HEAD` alongside `GET` on all MCP discovery metadata endpoints
  (`/.well-known/oauth-protected-resource*`, `${endpointPath}/server-card`, and
  `/.well-known/ai-catalog.json`) (#246).
- Attached Drizzle relational codecs to `tx.database` and nested savepoints via
  `withApplicationPostgresRelationalCodecs` so `jsonb` columns store native
  JSON values without double-encoding while raw `sql.unsafe` and `tx.unsafe`
  stay native (#250).
- Rejected expired relational query budget guards (SQLSTATE `25P04`)
  asynchronously via `Promise.reject` and lazy rejecting stubs while preserving
  synchronous Drizzle query-builder chaining and synchronous `tx.rollback()`
  pass-through, preventing `UnhandledPromiseRejection` crashes in `Promise.all`
  (#251).
- Derived fixed schedule `instance.revision` from the full canonical
  `applicationScheduleDesiredStateDigest` across `@archimancy/runtime-rivet`,
  `@archimancy/archimancy`, and `@archimancy/runtime-hatchet` so non-cadence
  policy changes reconcile without revision conflicts (#252).
- Paired soft `kubernetes.io/hostname` `topologySpreadConstraints` with
  preferred hostname `podAntiAffinity` (`weight: 100`) across generated serving
  and application `Deployment`s, preserving explicit caller overrides and
  aligning consolidated reactive worker selectors (#253).
- Deduplicated full remote CI when opening pull requests with `run-full-ci`
  already set, added wrapped `ApplicationWorkflowObservationError` not-found
  chain tests, replaced the fragile temp-path `'17'` sentinel in
  `workflow-batch-metafile`, and switched
  `billing-projection-lifecycle-transaction` to `Date.now()`-relative
  timestamps (#247, #248, #254).

### Upgrade

- **Workflow `cancel()` return shape (`#249`):** `workflowRunActor.cancel()` no
  longer returns `childrenCancelled` (the number of children cancelled during
  the call in `v0.1.23`), because children are now cancelled in the background
  and the result is `{ cancelled }`.
- **Fixed schedule revisions (`#252`):** Every fixed schedule receives a new
  canonical full-state `revision` digest and re-registers once cleanly on
  upgrade.
- **Preferred hostname `podAntiAffinity` (`#253`):** Cluster autoscalers such
  as Karpenter honour preferred hostname `podAntiAffinity` when provisioning,
  so high-replica deployments may provision additional nodes to spread replicas
  across hosts.

## v0.1.23

- Gated full remote CI to `push` on `main`, `workflow_dispatch`,
  `workflow_call`, `release/*` pull requests, and pull requests carrying the
  `run-full-ci` label, while ordinary pull requests run a fast zero-build
  static, hygiene, docs, and release check gate (#235, #237).
- Removed the unreachable affected-package scoping path from
  `scripts/resolve-ci-scope.mjs` and `.github/workflows/ci.yml`, and isolated
  the `pull_request` `labeled` trigger into `.github/workflows/ci-full-label.yml`
  (`CI (Full Label)`) so unrelated labels never cancel active runs or mask
  failed checks (#237).
- Bounded Rivet workflow catch-up concurrency, migration queries, and SQLite
  memory budgets with `durableSlots` and process-wide `maintenanceSlots` /
  `durableSlots` semaphores (including `runWhileParked` deadlock safety),
  single-statement `PRAGMA user_version` `onMigrate` fast paths on run,
  idempotency, and schedule actors, fail-closed schedule overlap on transient or
  infrastructure `observeRun` errors (treating `actor_not_found` runs as
  inactive), deterministic overdue catch-up jitter via
  `ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS`, proportional `RIVETKIT_SQLITE_OPT_*` and
  65% `NODE_OPTIONS` memory budgets on Rivet worker deployments, and a periodic
  5-minute low-concurrency `applicationWorkflowSchedule` rehydration watchdog
  (#236).
- Preflighted `GET <basePath>/health` (preserving subpaths, stripping
  query/fragment, bounded 3-second timeout, and guarded body cancellation)
  before spawning RivetKit's serverful envoy and widened retryable and failure
  classification in Rivet delivery and attachment loops so serving processes
  start cleanly when the workflow engine is temporarily unreachable (#238).
- Defaulted generated serving and application `Deployment`s to soft
  `kubernetes.io/hostname` `topologySpreadConstraints` (`maxSkew: 1`,
  `whenUnsatisfiable: 'ScheduleAnyway'`), preserving explicit caller
  constraints and keeping consolidated reactive worker selectors and
  compatibility keys aligned (#239).

### Upgrade

- **Rivet workflow memory & catch-up pacing (`#236`):** Rivet workflow worker
  deployments now apply proportional `RIVETKIT_SQLITE_OPT_*` and 65%
  `NODE_OPTIONS` heap budgets and spread overdue schedule catch-up via
  `ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS`. Transient/infrastructure `observeRun`
  failures fail closed for schedule overlap checks while `actor_not_found`
  (destroyed or expired) runs continue to be treated as inactive.
- **Serving Deployment topology spread (`#239`):** Generated serving and
  application `Deployment`s now default to soft hostname spreading
  (`whenUnsatisfiable: 'ScheduleAnyway'`), which improves multi-node resilience
  without blocking scheduling on smaller clusters; explicit caller constraints
  are preserved.
- **Rivet envoy health preflight (`#238`):** Workloads joining a Rivet engine
  now probe `<basePath>/health` before starting a serverful envoy so
  unreachable-engine scale-ups degrade cleanly with background retries instead
  of crashing at startup.
- **CI trigger policy (`#235`, `#237`):** Apply the `run-full-ci` label to run
  full remote CI on non-release pull requests. Unrelated labels are handled by
  the separate `CI (Full Label)` workflow and no longer overwrite or cancel `CI`
  check-runs.

## v0.1.22

- Enabled PostgreSQL HOT updates on `archimancy_operational_observations` by
  setting `fillfactor = 70`, removing `observed_at` from secondary indexes on
  fresh tables, and adding `rebuildLegacyObservationIndexesConcurrently(sql)`
  for non-blocking concurrent index migration on existing databases (#223).
- Added validated `publicGateway.clientIpDetection` (`xForwardedFor.trustedCidrs`)
  emission on Envoy Gateway `ClientTrafficPolicy`, migrating
  `enableProxyProtocol: true` to `proxyProtocol: { optional: false }` for Envoy
  Gateway `v1.10.0+` (#230).
- Added native hardened `batch/v1` `CronJob` builders in
  `@archimancy/runtime-kubernetes`, opt-in `start-agentic` `jobRuntime` wiring,
  and build-time `@sha256:` image digest resolution in
  `@archimancy/deployment-compiler` (#231).
- Added bounded exponential-backoff retries on transient GHCR manifest
  propagation `404`, `429`, and `5xx` responses in anonymous container image
  verification workflows (#232).
- Forwarded optional, validated `inCluster.rivet.extraEnv` entries onto the
  Rivet control-plane `StatefulSet` container while rejecting invalid,
  duplicate, static credential, and reserved prefixes (#233).

### Upgrade

- **Observation index migration (`#223`, `@archimancy/operations`, `@archimancy/operations-ui`):**
  Startup SQL leaves legacy `observed_at` indexes untouched on existing
  databases; existing databases keep legacy indexes until an operator or
  non-transactional migration calls
  `rebuildLegacyObservationIndexesConcurrently(sql)` from
  `@archimancy/operations` outside a transaction block. Additionally, consumers
  applying `@archimancy/operations-ui` schema changes via `drizzle-kit` would
  get a blocking index swap from the renamed canonical `*_hot_idx` indexes
  unless concurrent replacement is run first.
- **Envoy Gateway `ClientTrafficPolicy` (`#230`, `@archimancy/deployment-compiler`, `@archimancy/deployment-typekro`):**
  `ClientTrafficPolicy` now emits `proxyProtocol: { optional: false }` instead
  of deprecated `enableProxyProtocol: true` (Envoy Gateway `v1.10.0+`). When a
  custom `proxyProtocolListeners` list is configured alongside
  `clientIpDetection`, `clientIPDetection` only covers those configured
  listeners (and `TLSRoute` passthrough listeners remain excluded).
- **Scheduled jobs and digest resolution (`#231`, `@archimancy/runtime-kubernetes`, `@archimancy/deployment-compiler`, `@archimancy/start-agentic`):**
  Native hardened `batch/v1` `CronJob` workloads, opt-in `start-agentic`
  `jobRuntime` wiring, and build-time `@sha256:` image digest resolution.
- **Release CI image verification (`#232`):** Bounded exponential-backoff retry
  on transient GHCR manifest propagation `404`/`429`/`5xx` in anonymous image
  verification.
- **Rivet `extraEnv` (`#233`, `@archimancy/deployment-compiler`):** Opt-in
  validated `inCluster.rivet.extraEnv` passthrough (rejecting invalid names,
  duplicates, static AWS keys, and managed/reserved `AWS_*` / auth / database /
  storage credential prefixes; omitted cleanly when unset).

## v0.1.21

- Registered command subject sets once via `registerSubjects` and polled by
  SHA-256 digest via `pullRegistered` with a 4-digest recency cap per
  `(consumer, channel)`, transparent re-registration on
  `subjects_not_registered` eviction, and rolling-deploy fallback (#218, #225).
- Enforced `envoyGateway.publicGateway.allowedPublicHostnames` and
  `protectedDomain` on public satellite hub `HTTPRoute` hostnames across
  `@archimancy/deployment-contract`, `@archimancy/deployment-compiler`, and
  `@archimancy/compiler` while leaving internal satellite hubs unchanged (#219).
- Retried transient npm CDN tarball `404`, `429`, and `5xx` responses during
  the published release smoke propagation probe while failing fast on
  non-retryable `4xx` responses (#220, #225).
- Propagated the full Rivet event-log environment (including shard count,
  retention seconds, and `drainLegacyStream`) on lakehouse publisher workloads
  (#221).
- Added opt-in Barman PostgreSQL backup compression options (`dataCompression`
  and `walCompression`: `'gzip' | 'zstd'`, defaulting to `'gzip'`) across
  `@archimancy/deployment-compiler` and `@archimancy/deployment-typekro` (#222).
- Enforced canonical RFC 4648 Section 3.5 base64url trailing-bit checks when
  decoding signed envelopes (#224).
- Added opt-in `--include-held-orphans` mode (default `false`) to
  `archimancy outbox dismiss-unrecoverable` (#226).
- Injected `ObjectStorage` handles into compiled job workers and guarded EKS
  Pod Identity binding for `jobRuntime.jobServiceAccount` (#227).
- Ignored deployment-incremented `authorityRevision` and `catalogRevision` when
  matching execution-attempt durable command admission evidence while keeping
  non-execution principals and all authority, scope, and cancellation checks
  strictly enforced (#228).

### Upgrade

- **Public satellite hub hostname allowlist (#219):** Satellites declaring
  `exposure.visibility: 'public'` now fail closed during EKS compilation unless
  their effective `HTTPRoute` hostname is listed under
  `envoyGateway.publicGateway.allowedPublicHostnames` for the product
  environment and outside `protectedDomain`. Internal satellite hubs remain
  unchanged.
- **Job worker object storage and Pod Identity (#227):** Compiled job workers
  now receive bound `ObjectStorage` handles and guard EKS Pod Identity bindings
  against `jobRuntime.jobServiceAccount`.
- **Execution-attempt admission matching (#228):** In-flight managed executions
  retrying across rolling deploys that advance `authorityRevision` or
  `catalogRevision` now adopt their prior durable command admission when
  execution identity, causal principal, matched permissions/grants, target,
  scope evidence, cancellation revision, trusted context digest, and input
  digest match. Human and machine principals remain strictly bound to their
  recorded revisions.
- **Opt-in knobs (#222, #226):** Barman `dataCompression` / `walCompression`
  (default `'gzip'`) and `archimancy outbox dismiss-unrecoverable --include-held-orphans`
  (default `false`) preserve existing behavior when omitted.

## v0.1.20

- Split `package-consumer-smoke` out of `Packages and performance` and widened
  CI test shards to 16 single-worker shards with 8 GiB heap headroom (#205).
- Parallelized `deploy.yml` release gates and overlapped npm publication with
  container image builds while keeping published artifact builds cache-free
  (#206).
- Stripped `null` and empty `nodeSelector` entries on `StatefulSet` creation,
  with surgical `PATCH` pruning for `StatefulSet` expansion (#207).
- Made signature-tamper assertions flip the second-to-last base64url character
  deterministically instead of risking random collisions (#208).
- Verified UTF-8 `inputBytes` when comparing compact command-inbox envelopes
  against inline envelopes during idempotent replay (#209).
- Added bounded exponential backoff for actor-store alarm dispatch failures and
  preserved `firingCount` across `armAlarms` re-arms (#210).
- Switched `processOwnerFixture` to the standard 5-second default
  `requestTimeoutMs` to avoid spurious CI timeouts (#211).
- Sanitized workflow-engine `nodeSelector` entries on typed `batch/v1` `Job`
  and `HelmRelease` inputs to omit `null` and empty values (#212).
- Scoped finite Kubernetes `Job` workloads to least-privilege `archimancy_w_*`
  PostgreSQL roles, projected `ARCHIMANCY_JOB_DATABASE_SECRET_NAME` /
  `ARCHIMANCY_JOB_DATABASE_SECRET_NAMES`, and moved `archimancy_job_runs` and
  `archimancy_query_batch_*` schemas (including legacy column upgrades) into
  framework migrations (#213).
- Preserved the `public` Gateway target on public satellite hubs, required
  explicit non-root, non-internal `pathPrefix` values on public satellites, and
  added opt-in `satelliteHttpRoutes` on `ApplicationEksProductSpec` (#214).
- Eliminated Rivet settled-child disposal races, duplicate `compactCompletedRun`
  alarms, and `action_not_found` errors during rolling upgrades (#215).
- Deferred scheduled Rivet actor `c.destroy()` calls past post-execution commits
  with a durable 60-second safety-net alarm and synchronous `destroyingActors`
  barrier, skipped SQLite `DELETE`/`UPDATE`/`VACUUM` past `destroyAtMs`, and
  hardened `ackParentSettled` commit verification and abort handling (#216).

### Upgrade

- **Public satellite hubs and `satelliteHttpRoutes` (#214):** Satellites with
  `exposure.visibility: 'public'` now target the `public` Gateway and require an
  explicit non-root, non-internal `pathPrefix` (rejecting `'/'`,
  `/v1/internal`, `/__archimancy`, and ancestor prefixes such as `/v1`);
  internal satellite hubs remain unchanged. Opt-in `satelliteHttpRoutes` is
  available on `ApplicationEksProductSpec`.
- **Finite Job database roles and migrations (#213):** Finite Kubernetes `Job`
  workloads now bind least-privilege `archimancy_w_*` PostgreSQL roles and
  receive `ARCHIMANCY_JOB_DATABASE_SECRET_NAME` /
  `ARCHIMANCY_JOB_DATABASE_SECRET_NAMES`. `archimancy_job_runs` and
  `archimancy_query_batch_*` tables (including legacy column upgrades) are now
  managed by framework migrations rather than deferred runtime DDL.
- **Rivet actor disposal and alarm hardening (#215, #216):** Scheduled
  `compactCompletedRun` and `expireIdempotency` destruction now runs deferred
  after RivetKit's post-execution commit with a durable 60-second safety-net
  alarm and synchronous `destroyingActors` barrier; terminal actors past
  `destroyAtMs` skip SQLite `DELETE`/`UPDATE`/`VACUUM`, and
  `ackParentSettled` tolerates `action_not_found` during rolling upgrades.
- **`nodeSelector` sanitization (#207, #212):** Fresh `StatefulSet` and
  `batch/v1` `Job` creation plus workflow-engine `HelmRelease` inputs no longer
  emit `null` or empty-string `nodeSelector` entries; `StatefulSet` expansion
  retains surgical `PATCH` pruning.

## v0.1.19

- Self-inlined unpublished pointer rows (both unrefused and refused, bounded
  per maintenance tick) from expired public-stream partitions into
  `archimancy_event_outbox` before checking `stream_held`, preventing stalled
  or refused outbox entries from pinning expired partitions on disk (#193).
- Added opt-in declarative `bookkeepingRetention` (`replayWindowSeconds`,
  `publicStreamWindowSeconds`) on `ApplicationEksProductSpec`, projecting
  validated `ARCHIMANCY_BOOKKEEPING_*` environment variables onto
  `command-processor` runtime containers (#194).
- Compared function-native `command_inbox` submitted-input envelopes by
  `inputDigest` across inline and compact shapes for rolling-deploy
  compatibility (#195).
- Plumbed opt-in `layout.http[].readEndpointMode` (`'r' | 'ro' | 'prefer-ro'`)
  end-to-end across `@archimancy/core`, `@archimancy/compiler`, and
  `@archimancy/deployment-compiler` into EKS workload database bindings (#196).
- Disposed settled 1-to-1 child workflow actors by default after roughly 1
  second (parents cache settled outcomes per `childRunId` for repeated-`key`
  calls) and added opt-in `workflowRetentionMs` / `idempotencyRetentionMs`
  (`ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS`,
  `ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS`, preserving 7-day defaults
  when omitted) (#197).
- Plumbed opt-in `eventLog.retentionSeconds` (60-second minimum;
  `ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS` overrides the code option; 7-day
  default preserved when omitted) across deployment contracts, compilers, and
  `@archimancy/runtime-rivet` (#198).
- Eliminated `actor-store-actor` alarm lost-wakeup races across self-rescheduled
  alarms, dispatch rejections, and concurrent or past-due `armAlarms` calls
  (#199).
- Upgraded transitive dependencies `glob` (`14.0.9` to `15.0.14`), `js-yaml`
  (`4.3.2` to `4.3.3`), and `ws` (`8.23.3` to `8.23.4`) to resolve published
  security advisories with zero audit-baseline exemptions (#200, #203).
- Added opt-in declarative `workflowRetention` (`workflowRetentionSeconds`,
  `idempotencyRetentionSeconds`) on `ApplicationEksProductSpec`, projecting
  `ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS` and
  `ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS` onto Rivet workflow runtime
  containers with unchanged output when unset (#201).
- Anchored `outbox-refused-floors-plan` vertical test fixture rows in a single
  UTC daily partition for deterministic query-plan verification across UTC
  midnight (#202).

### Upgrade

- **Settled child workflow disposal (#197):** Settled 1-to-1 child workflow
  actors are now disposed by default after about 1 second, and their run IDs
  then stop answering status lookups. Parent workflows retain settled outcomes
  locally so repeated explicit-`key` child calls do not re-run; explicit
  `runId` children keep their full retention floor.
- **Event log retention (#198):** `EventLog.rivet` `retentionSeconds` now
  enforces a `60`-second minimum, and `ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS`
  overrides the code-configured `retentionSeconds` option when set (7-day
  default unchanged when omitted).
- **Opt-in EKS retention and read-endpoint knobs (#194, #196, #201):**
  `bookkeepingRetention`, `layout.http[].readEndpointMode`, and
  `workflowRetention` are all opt-in and leave compiled output unchanged when
  omitted.

## v0.1.18

- Set a `10_000` ms default idle `sleepTimeout` (overridable via
  `sleepTimeoutMs`) on Rivet workflow run and idempotency actors, and lowered
  default completed-run payload compaction from `24h` to `1h` while preserving
  the 7-day `retain_until` destruction floor (#183).
- Refreshed the caller turn `deadline` to `Date.now() + 60_000` when signing
  durable actor-outbox workflow-start admission envelopes in
  `deliverApplicationActorWorkflowStart`, preventing permanent
  `ADMISSION_DEADLINE_EXPIRED` retry failures after short RPC deadlines expire
  (#185).
- Eliminated random-heap-fetch tie-breaks on
  `archimancy_event_outbox_deliverable_by_partition` and duplicate refused-row
  scans in `observePostgresOutboxLag`, and scoped `refused_floors` in `probeSql`
  to probed partitions (#188).
- Verified scanned row counts against `SELECT count(*)` fail-closed before
  writing `ctid`-scanned bookkeeping archive receipts, and bounded concurrent
  command-processor background maintenance lanes by PostgreSQL pool size with
  fair round-robin rotation (#189).
- Added PostgreSQL server binaries (`/usr/lib/postgresql/*/bin`) to `PATH` in CI
  `test-shards` so `initdb`-gated PostgreSQL vertical suites execute in CI
  (#187).
- Gave the full product-shell discovery test in
  `packages/start-agentic/test/generator.vertical.test.ts` a `90_000` ms
  timeout matching its sibling compiler discovery test (#186).

### Upgrade

- Finished Rivet workflow runs now drop input, metadata, and progress payloads
  after `1h` instead of `24h` (`rivetDefaultCompletedRunRetentionMs`, while
  actor destruction still preserves the 7-day `retain_until` replay floor)
  (#183). Deployments that inspect finished run payloads beyond `1h` can
  configure `ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS` (or set it to
  `'false'` to disable compaction).

## v0.1.17

- Preserved the outer lifecycle transaction on compiled stream processors that
  combine declared operations with function-native `write` transactions,
  forwarded the active PostgreSQL transaction to nested native model calls, and
  bound `applicationNativeModelMethodSymbol` metadata on compiled native model
  read/write handles so `atomicApplicationNativeModelEdit` works in compiled
  bundles (#181).
- Cached resolved Rivet actor IDs in a bounded per-client O(1) LRU cache
  (`4_096` entries with single-flight resolution coalescing, compare-and-evict
  stale-actor invalidation, and a single retry on lifecycle routing errors) and
  routed repeated event-log, actor-store, scheduler, host, and workflow RPCs
  via direct `getForId(actorId)` instead of dynamic `getOrCreateForKey` gateway
  lookups (#182).
- Scanned expired PostgreSQL bookkeeping partitions sequentially by `ctid`
  (`Tid Range Scan`, `maxPagesPerBatch: 256`) during lakehouse archival and
  decoupled command-processor archival, retention maintenance, and model-change
  compaction locks so long archive runs never starve partition maintenance or
  compaction (#177).
- Parallelized full CI typechecking (3 shards), compiler integration suites
  (2 groups), packages/performance checks, and Cargo-cached Rust checks within
  the 20-runner budget (#178).
- Shared compiled `packages/*/dist` across release workflow jobs via same-run
  artifacts (`-${GITHUB_RUN_ATTEMPT}` safe) and removed `actions/cache` from
  published npm and container artifact paths (#179).
- Added `bun run check:package-audit` to CI on release, dependency/lockfile,
  and full runs so published dependency advisories are caught before tagging
  (#180).

### Upgrade

- No breaking changes or manual migration steps are required when upgrading
  from `v0.1.16` to `v0.1.17`.

## v0.1.16

`v0.1.15` was never published: its tag run stopped fail-closed at
`check:package-audit` on two newly published transitive advisories. `v0.1.16`
supersedes `v0.1.15` directly from `v0.1.14`, resolving both advisories and
carrying forward all six changes prepared for `v0.1.15`.

### Security

- Upgraded the `minimatch` override from `11.0.13` to `11.0.31` (resolves
  `GHSA-p9q2-3w37-w9wr`).
- Upgraded the `tar` override from `8.1.9` to `8.2.3` (resolves
  `GHSA-q375-c72j-q2hj`).

### Changes (carried forward from unpublished `v0.1.15`)

- Shared a single cached workspace build across CI jobs, cached Playwright
  Chromium exclusively for browser-testing shards, and widened CI test sharding
  from 6 to 12 shards (#167).
- Added a `release-preflight` job, Bun install caching on non-publishing
  release gates, guarded Rust toolchain setup on `v0.1`, and 13-layer
  topological parallel npm publishing with retry and integrity recovery while
  preserving strict `gates -> images -> npm` ordering and fresh builds for
  published artifacts (#168).
- Hardened local Rivet engine startup polling diagnostics and timeouts (with
  token redaction across chunks) and stabilized the local-dev reactive
  build-owner fixture timeout (#169).
- Emitted bare 64-character hex `trustedContextDigest` values for compiled
  `http.webhook` routes matching `@archimancy/archimancy` task-operation
  validation (fixing `HTTP 500` failures on webhook routes with
  `operationAliases`), and included safe `errorName` metadata in server-side
  `archimancy-http-route-failure` logs without leaking messages, stacks, or
  secrets (#170).
- Propagated `bookkeeping: { recordSnapshot: false }` across workflow-nested
  command operations, `ApplicationModelOperationOptions`, function-native
  `Model.insert` and `Model.edit`, `nativeWriteModels`, and feed workers while
  preserving migration-recovery snapshots and byte-identical output for default
  models; replayed `Model.insert` operations under `recordSnapshot: false`
  return a rebuilt record from the submitted input (#172).
- Added optional validated `workingSetMiB` (`16..65536`) and `resources` sizing
  on Satellite Hub options (`SATELLITE_HUB_RESOURCES_INVALID`, preserving
  `'1Gi'`/`'512Mi'` defaults when omitted) and optional validated
  `ARCHIMANCY_BOOKKEEPING_REPLAY_WINDOW_SECONDS` /
  `ARCHIMANCY_BOOKKEEPING_PUBLIC_STREAM_WINDOW_SECONDS` (`3600..31_536_000`,
  defaulting to `86400`) (#174).

### Upgrade

- No breaking changes or manual migration steps are required when upgrading
  from `v0.1.14` to `v0.1.16`. All new sizing and retention settings are opt-in
  and preserve previous defaults.

## v0.1.15

Unpublished — superseded by `v0.1.16` (stopped fail-closed at
`check:package-audit` on `GHSA-p9q2-3w37-w9wr` and `GHSA-q375-c72j-q2hj`).

- Shared a single cached workspace build across CI jobs, cached Playwright
  Chromium exclusively for browser-testing shards, and widened CI test sharding
  from 6 to 12 shards (#167).
- Added a `release-preflight` job, Bun install caching on non-publishing
  release gates, guarded Rust toolchain setup on `v0.1`, and 13-layer
  topological parallel npm publishing with retry and integrity recovery while
  preserving strict `gates -> images -> npm` ordering and fresh builds for
  published artifacts (#168).
- Hardened local Rivet engine startup polling diagnostics and timeouts (with
  token redaction across chunks) and stabilized the local-dev reactive
  build-owner fixture timeout (#169).
- Emitted bare 64-character hex `trustedContextDigest` values for compiled
  `http.webhook` routes matching `@archimancy/archimancy` task-operation
  validation (fixing `HTTP 500` failures on webhook routes with
  `operationAliases`), and included safe `errorName` metadata in server-side
  `archimancy-http-route-failure` logs without leaking messages, stacks, or
  secrets (#170).
- Propagated `bookkeeping: { recordSnapshot: false }` across workflow-nested
  command operations, `ApplicationModelOperationOptions`, function-native
  `Model.insert` and `Model.edit`, `nativeWriteModels`, and feed workers while
  preserving migration-recovery snapshots and byte-identical output for default
  models; replayed `Model.insert` operations under `recordSnapshot: false`
  return a rebuilt record from the submitted input (#172).
- Added optional validated `workingSetMiB` (`16..65536`) and `resources` sizing
  on Satellite Hub options (`SATELLITE_HUB_RESOURCES_INVALID`, preserving
  `'1Gi'`/`'512Mi'` defaults when omitted) and optional validated
  `ARCHIMANCY_BOOKKEEPING_REPLAY_WINDOW_SECONDS` /
  `ARCHIMANCY_BOOKKEEPING_PUBLIC_STREAM_WINDOW_SECONDS` (`3600..31_536_000`,
  defaulting to `86400`) (#174).

### Upgrade

- No breaking changes or manual migration steps are required when upgrading
  from `v0.1.14` to `v0.1.15`. All new sizing and retention settings are opt-in
  and preserve previous defaults.

## v0.1.14

- Added `publicIngress.mode: 'gateway'` on EKS product plans and TypeKro
  compositions (`HTTPRoute` attachment on the shared `public` Envoy Gateway,
  Envoy pod-selector `NetworkPolicy`, and Route 53 Alias DNS records) with
  fail-closed validation against disabled gateways, unauthorized hostnames,
  missing load balancer outputs, and ALB-only fields (#155).
- Preserved plan trial offers when runtime checkout promotion options
  (`promotionCodeId` or `allowPromotionCodes`) are supplied in
  `@archimancy/billing` (#156).
- Marked command processors `degraded` on outbox relay failures, bounded S3
  credential lookup timeouts, and surfaced the configured `requestTimeoutMs` in
  diagnostics in `@archimancy/archimancy` (#157).
- Paginated `identitySessions` across all pages and hoisted
  `publicOrigin` same-origin enforcement onto every mutating route (`POST`,
  `PUT`, `PATCH`, `DELETE`) in `@archimancy/identity` and
  `@archimancy/identity-ory` (#158).
- Added `inCluster.rivet.secretStore: 'ssm-parameter-store'` (moving Rivet
  admin token storage to SSM Parameter Store SecureString) and
  `envoyGateway.persistCertificatesInSecretsManager: false` opt-out across
  `@archimancy/deployment-contract`, `@archimancy/deployment-compiler`, and
  `@archimancy/deployment-typekro` (#159).
- Added opt-in Envoy Gateway `SecurityPolicy` external authorization (`extAuth`)
  support across `@archimancy/deployment-compiler` and
  `@archimancy/deployment-typekro` (#160).
- Added bound workflow feed client support (`feedCaptures: 'bound'`) with
  runtime endpoint projection in `@archimancy/compiler` (#161).
- Added CNPG `readEndpointMode: 'r' | 'ro' | 'prefer-ro'` and a bounded
  multi-host TCP dialer in `@archimancy/runtime-postgres` and deployment
  packages so read-only workloads prefer replicas while falling back cleanly
  when standbys are unavailable (#162).
- Allowed `public` `TLSRoute` resources to claim admitted
  `publicCustomHostnames` entries in the `archimancy-gateway-route-hostnames`
  `ValidatingAdmissionPolicy` when `allowPublicTlsRoute` is `true`, while
  preserving exact tenant binding, internal/public separation, and fail-closed
  behavior when `allowPublicTlsRoute` is omitted or `false` (#163).
- Automatically upgraded the `archimancy_authority_records_change_position`
  trigger `WHEN` clause (and backfilled legacy `NULL` `change_position` rows)
  to cover `roleAssignment` records in `@archimancy/operations` so running
  instances observe new and revoked role assignments immediately (#164).
- Inlined verified static external outputs (such as
  `route53/hosted-zone-reference` outputs for `certManager.extraDnsZones` and
  `externalDns.extraDnsZones`) into TypeKro compositions in
  `@archimancy/deployment-alchemy` without emitting bogus Alchemy resource
  dependencies, while failing closed on missing keys, non-primitive values, and
  ambiguous multi-resource producers (#165).

### Upgrade

- **Same-origin enforcement on mutating identity routes (`#158`):**
  `createApplicationIdentityHttpHandler` now enforces same-origin protection on
  every mutating identity route (`POST`, `PUT`, `PATCH`, `DELETE`). Deployments
  using `createApplicationIdentityHttpHandler` behind a TLS-terminating proxy
  **must configure `publicOrigin`** or sign-in and other mutating identity
  requests will return `403`.
- **Switching `inCluster.rivet.secretStore` (`#159`):** Switching
  `inCluster.rivet.secretStore` (`'secrets-manager'` vs `'ssm-parameter-store'`)
  on an existing platform creates a new Rivet admin token; existing consumers
  must be redeployed to pick up the new token.
- **Multi-host libpq URLs under `readEndpointMode: 'prefer-ro'` (`#162`):**
  `readEndpointMode: 'prefer-ro'` writes a two-host libpq PostgreSQL connection
  URL (`host1:5432,host2:5432`) handled natively by the Archimancy framework
  pool (`@archimancy/runtime-postgres`). Standard JavaScript `new URL()` and
  some third-party clients cannot parse multi-host libpq URLs.
- **Automatic `roleAssignment` trigger upgrade (`#164`):** Existing databases
  created before `0.1.13` (including those already running `0.1.13`)
  automatically upgrade the `archimancy_authority_records_change_position`
  trigger `WHEN` clause on first startup (and backfill any legacy `NULL`
  `change_position` rows) so running instances observe new and revoked
  `roleAssignment` changes immediately without restart, using a zero-lock
  read-only `pg_get_triggerdef` check on already-upgraded databases.

## v0.1.13

- Isolated command processor relay (`relayPostgresEventOutbox`,
  `relayPostgresCommandOutbox`), model-change positioning
  (`positionApplicationModelChanges`), and maintenance/observation phases into
  independent error boundaries, and added bounded `requestTimeoutMs` (default
  `60s`), caller `AbortSignal` propagation, already-aborted fast-fail,
  unhandled-rejection suppression, and body cancellation to Iceberg S3 object
  storage (`createIcebergS3ObjectStorage`, `createS3BookkeepingArchiveSink`)
  (#145).
- Tracked `budgetSignal` and `callerSignal` separately across
  `relational-runtime.ts`, `query-gateway.ts`, and `feed-runtime.ts`,
  classifying true caller disconnects as `ARCHIMANCY_QUERY_CALLER_ABORTED`
  (HTTP `499 client_closed_request`) instead of SQLSTATE `25P04` (`503`), while
  keeping unrelated internal `AbortError`s and database errors unchanged (`500`)
  (#146).
- Surfaced Ory Kratos `devices[].user_agent` (`userAgent?: string`) on session
  device views and added `OryKratosIdentityAdapter.revokeOtherSessions`
  (paginating all `active=true&page_size=250` pages with SSRF-safe `page_token`
  extraction, cycle detection, `maxPages=100`, concurrent `404`/`410`
  idempotency, and preservation of the caller's current session),
  `DELETE /account/sessions`, `client.revokeOtherSessions()`, and optional
  `publicOrigin` same-origin validation (#147).
- Added `archimancy outbox dismiss-unrecoverable` and
  `dismissUnrecoverableEventOutbox` to safely settle permanently unrecoverable
  pointer-only event outbox refusals whose referenced
  `archimancy_public_stream_events` row was compacted away (dry-run default,
  fail-closed `to_regclass` guard, `published_at = outbox.created_at` with
  preserved `refusal` JSONB metadata `{ dismissed, dismissedAt,
  dismissedReason? }`), unblocking downstream partitions and aged partition
  drops (#148).
- Added provider-neutral and Stripe runtime Coupon and PromotionCode primitives
  (`createCoupon`, `createPromotionCode`, `updatePromotionCode`,
  `deactivatePromotionCode`, `listPromotionCodes` with fail-closed
  `livemode === !sandbox`, compiled-bundle `maintainedDependencies` parity, and
  modern `promotion.coupon` plus legacy `coupon` parsing), lifted the
  sandbox-only guard on live `startCheckout` `input.promotion`, and wired
  optional `promotionCodeId` and `allowPromotionCodes` through
  `PaymentCheckoutInput` and `Billing.startSelfServiceCheckout` (#149).
- Added unified public Envoy Gateway support
  (`envoyGateway.publicGateway.tlsCertificates`, `httpRedirect`, per-Gateway
  `EnvoyProxy` and multi-port `internet-facing` NLB with `proxyProtocolV2`,
  `certManager.extraDnsZones`, `archimancy-gateway-route-hostnames`
  `ValidatingAdmissionPolicy` extensions, and `public` Gateway `allowedRoutes`
  `matchExpressions: In ['public', 'internal']`) (#150).
- Replaced positional array-index suffixes in generated permission IDs with
  content-addressed `permission:<app>:<slug>:<hash16>` IDs and introduced
  first-class `ApplicationRoleAssignmentRecord` records
  (`kind: 'roleAssignment'` in existing `archimancy_authority_records`, zero DDL
  migration) resolved dynamically in `grantedRolesForIdentity`, `authorize`, and
  `revalidateReceipt` across writable and `readOnly: true` runtimes, plus
  `bootstrapRoleAssignment`, `roleAssignmentsForIdentity`,
  `revokeRoleAssignmentForIdentity`, and updated
  `archimancy operator bootstrap`/`revoke` CLI support (#151).
- Updated `archimancy_authority_audit` inserts in `@archimancy/operations` and
  `@archimancy/mcp` from `ON CONFLICT (application, id) DO NOTHING` to
  `ON CONFLICT DO NOTHING` in preparation for future daily range partitioning
  (#152).
- Refused `serviceType: 'LoadBalancer'` on `envoyGateway.internalEnvoyProxy` at
  both plan-compilation (`ENVOY_PROXY_CONFIG_INVALID`) and TypeKro composition
  render time (#153).

### Upgrade

- **One-time permission and static grant ID change (`#151`):** Every generated
  application permission ID and static grant ID built from them changes once
  when upgrading to `0.1.13` (dropping positional array-index suffixes in favor
  of content-addressed IDs). Static framework grants reconcile cleanly on
  deploy, but any runtime-created roles or grants referencing old positional
  permission IDs are **not** carried over automatically — audit and update
  runtime-created roles and grants before upgrading.
- **CLI and application runtime version alignment (`#151`):** Upgrade
  `@archimancy/cli` and deployed application runtimes to `0.1.13` together. An
  older CLI's `archimancy operator revoke` only revokes legacy direct grants
  and will leave a new `RoleAssignment` active, while a `0.1.13` CLI's
  `archimancy operator bootstrap` against an older pre-`0.1.13` app runtime
  writes a `RoleAssignment` record that the older app cannot yet evaluate
  (reporting granted while granting no permissions).
- **`revokeRoleForIdentity` return value (`#151`):**
  `revokeRoleForIdentity` returns only revoked direct grant records (`[]` when
  only a `RoleAssignment` was revoked); use `revokeRoleAssignmentForIdentity` to
  inspect revoked `RoleAssignment` records.
- **`role.revoked` audit principal (`#151`):** The `role.revoked` audit event
  currently records the revoked identity as `principal` rather than the actor
  performing the revocation.
- **Outbox dismissal (`#148`):** `archimancy outbox dismiss-unrecoverable`
  defaults to `--dry-run`; running `--apply` permanently settles matching
  missing-stream-row outbox rows and should only be executed by an operator
  after confirming dry-run output.

## v0.1.12

- Enabled live-mode Stripe webhook ingestion and catalog sync in
  `@archimancy/billing-stripe`: resolves modern Stripe API `2025-03-31.basil`+
  `items.data[0].current_period_{start,end}` with legacy top-level fallback
  across `stripeEvent`, `cancelSubscription`,
  `dispatchSubscriptionCancellation`, and `observeSubscriptionCancellation`;
  emits `cancelAtPeriodEnd`, accepts `customer.subscription.paused` and
  `customer.subscription.resumed`, and exposes `refreshWebhookSubscription` in
  live mode; enforces fail-closed `livemode === !sandbox` validation on events,
  objects, and managed subscription items; and exposes `syncCatalog` in live
  mode with live `archimancy_*` IDs (#136).
- Isolated missing-stream-row (`archimancy-eventlog-outbox-missing-stream-row`)
  and malformed-envelope (`archimancy-eventlog-outbox-invalid`) event outbox
  poison pills per row in `@archimancy/archimancy` (`postgres-outbox-runtime`)
  across Stage 1, Stage 2, `runPartitionQueue`, and `publishBatch` so healthy
  sibling partitions keep delivering without breaking per-partition FIFO order,
  and guarded `archimancy outbox retry-refused` with a `to_regclass` + `EXISTS`
  recoverability check on `archimancy_public_stream_events` reporting
  `unrecoverableMissingStreamRow` (#137).
- Fixed signed-in principal admission (`admitPrincipal`), role lookup
  (`grantedRolesForIdentity`), receipt revalidation (`revalidateReceipt`), and
  capability observation no-op (`observe` / `#verifyActivatedCatalog`) on
  `readOnly: true` operation authority runtimes in `@archimancy/operations`
  while keeping write mutations fail-closed (#138).
- Added `secretsmanager:DeleteResourcePolicy` to the `certificateKeeper` IAM
  policy statement (strictly scoped to retained certificate secret ARNs) in
  `@archimancy/deployment-compiler` (#139).
- Eliminated the `pg_catalog.pg_settings` view scan on every PostgreSQL feed
  transaction in `@archimancy/archimancy` by checking the active timeout via a
  direct `pg_catalog.current_setting` and `pg_catalog.interval` guard (#140).
- Wired maintained-module private provider bindings
  (`generatedApplicationProviderOperationValue` and
  `withApplicationProviderBindings`) into compiled feed workers in
  `@archimancy/compiler` (#141).
- Implemented and exported
  `@archimancy/deployment-compiler/providers/job-runtime-kubernetes` and wired
  opt-in `JobRuntime.kubernetes` (`uses.jobRuntime: 'kubernetes'`) into EKS
  product plans, bindings, and TypeKro compositions with immutable `@sha256:`
  image digest enforcement and separate submitter (`batch/v1` `jobs`
  `create`/`get`/`delete`) and unprivileged job-pod
  (`automountServiceAccountToken: false`, zero `RoleBinding`) ServiceAccounts
  (#142).
- Fixed bootstrap-role auto-expansion in `@archimancy/operations`
  (`reconcileStaticAuthorityManifest`) when deployments insert permissions
  before the end of a declared role and shift positional permission IDs
  (`bootstrapGrantIdPrefix` plus non-destructive `:slot-<N>` disambiguation)
  (#143).

### Upgrade

- **Stripe live mode (`#136`):** Live webhooks now enforce `livemode === true`
  (sandbox enforces `livemode === false`) on both the Stripe event and
  `data.object`. `startCheckout` with `input.promotion` remains sandbox-only,
  and live `syncCatalog` creates deterministic `archimancy_*` product IDs
  (adoption of pre-existing custom live product IDs is not yet automated).
- **Read-only operation authority runtimes (`#138`):** Grant revocations and
  role changes on `readOnly: true` runtimes reflect replica lag rather than
  immediate primary writes.
- **Kubernetes job runtime namespace isolation (`#142`):** Because the submitter
  ServiceAccount holds `batch/v1` `jobs` `create` permission (which can specify
  Secret mounts in its namespace), run `JobRuntime.kubernetes` workloads in a
  dedicated namespace (spawned job pods run under a separate
  `jobServiceAccount` with `automountServiceAccountToken: false` and no
  `RoleBinding`).
- **Bootstrap-role operators previously left partial (`#143`):** Existing
  bootstrap-role holders who were already left partially expanded by the earlier
  skipped expansion still need `bootstrapRole` /
  `archimancy operator bootstrap` re-run once to restore full role coverage.

## v0.1.11

- Bounded `@archimancy/runtime-rivet` `publishBatch` RPC slices by a `2 MiB`
  UTF-8 byte budget alongside the `256`-item count cap, emitting oversized
  single envelopes as 1-item slices instead of exceeding the `4 MiB` actor
  message limit (#130).
- Guarded transaction-local `statement_timeout` in `@archimancy/archimancy`
  PostgreSQL feed polling and retention pruning so shorter role, database, or
  session timeouts are never widened (#131).
- Aligned scaffolded `postgres` dependency ranges in `@archimancy/start-agentic`
  (`generator.ts`) and `scripts/package-consumer-smoke.mjs` to
  `3.4.9 || 3.4.11 || 3.4.12` (#132).
- Hardened the remaining four multi-`fsync` quota/reservation tests in
  `@archimancy/server`
  (`local-native-admission-observation-sink.vertical.test.ts`) with an explicit
  `5_000` ms `ioBudgetMs` without changing production defaults or timeout
  tests (#133).
- Exposed declarative and environment-variable configuration for Rivet workflow
  run retention (`completedRunRetentionMs?: number | false`,
  `ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS`) and expired idempotency actor
  destruction (`destroyExpiredIdempotencyActors?: boolean`,
  `ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS`) across
  `WorkflowEngine.rivet(...)`, `@archimancy/start-agentic` workflow profile
  helpers, compiled workload environment projection, and
  `@archimancy/runtime-rivet` host resolution and cache-key isolation, failing
  closed on invalid environment values while letting explicit options take
  precedence (#134).

### Upgrade

- **Opting out of Rivet actor destruction (`#134`):** Applications upgrading
  from `v0.1.9` or earlier that want to retain finished workflow run and
  idempotency actors indefinitely can now set
  `completedRunRetentionMs: false` and
  `destroyExpiredIdempotencyActors: false` declaratively on
  `WorkflowEngine.rivet(...)` (or via
  `ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS=false` and
  `ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS=false`).

## v0.1.10

- Enabled bounded destruction of completed Rivet workflow run actors and
  expired idempotency actors by default in `@archimancy/runtime-rivet`,
  preserving replay and child-run floors before actor destruction, guarding
  queued idempotency admissions, hardening alarm rescheduling, and adding
  `PRAGMA auto_vacuum = INCREMENTAL` with bounded incremental vacuuming after
  pruning on new/empty event-stream SQLite shards (#125).
- Parallelized Rivet schedule recovery (`recoveryConcurrency`, default `8`),
  `listSchedules` (default concurrency `8`), and durable workflow schedule
  rehydration (`rehydrateDurableWorkflowSchedules`, `concurrency` default `8`)
  with positive safe-integer validation and preserved result ordering (#126).
- Added request timeout (`requestTimeoutMs`, default `10_000` ms) and bounded
  retry backoff (`retryBackoffMs`, default `[250, 750]`) for idempotent
  session and flow-loading calls (`session`, `beginFlow`, `flow`) in
  `@archimancy/identity`, and replaced the inert password-only pre-flow form
  in `@archimancy/start-agentic` `AgenticAccountSession` with an accessible
  loading state and retry button (#127).
- Capped `@archimancy/identity` `requestTimeoutMs` and `retryBackoffMs` entries
  at the 32-bit signed `setTimeout` maximum (`2_147_483_647` ms, throwing
  `RangeError` when out of range) and shallow-copied `retryBackoffMs` at client
  construction so post-construction caller mutations cannot alter retry
  behavior (#128).

### Upgrade

- **Workflow and idempotency actor destruction enabled by default (`#125`):**
  `completedRunRetentionMs` now defaults to `24h` (previously `false`), floored
  by each run's replay window. To opt out, set
  `completedRunRetentionMs: false` and/or
  `destroyExpiredIdempotencyActors: false`.
- **Legacy terminal workflow runs (`#125`):** Pre-upgrade terminal runs with
  `retain_until IS NULL` receive only a conservative 7-day floor. If an
  application uses a replay window longer than 7 days, a legacy run replayed
  after 7 days can re-execute after upgrading.
- **Event-stream SQLite `auto_vacuum` (`#125`):**
  `PRAGMA auto_vacuum = INCREMENTAL` is automatically enabled only on new or
  empty event-stream SQLite shards; existing non-empty shards keep their
  current vacuum mode.
- **Identity client default timeout (`#127`, `#128`):** All
  `@archimancy/identity` client requests—including mutations—now time out after
  `10s` by default (`requestTimeoutMs`, validated as an integer in
  `1..2147483647`). Idempotent session and flow-loading calls (`session`,
  `beginFlow`, `flow`) retry with `retryBackoffMs` `[250, 750]`.

## v0.1.9

- Exposed `maxBackgroundColdReads` (`RIVET__STORAGE__MAX_BACKGROUND_COLD_READS`,
  positive safe integer `>= 1`; omitted keeps `'16'`) across
  `ApplicationAwsPlatformRivet`, `RivetPlatformSpec`, and
  `RivetControlPlaneOptions` (#118).
- Inlined all six remaining `requireBillingProviderMethod` checks in
  `@archimancy/billing` (`refreshLegacyProviderSubscription`,
  `previewSubscriptionChange`, `changeSubscription`, `cancelSubscription`,
  `resumeSubscription`, `reportUsage`), removed the unused module-scope
  helper and `BillingProviderMethodName` type, and added compiled-bundle
  execution and fail-closed unbound coverage for `Billing.cancelSubscription`
  (#119).
- Unified compile-time (`command-handler-closure.ts`) and runtime
  (`application-models.ts`, `application-route-source.ts`) allowed-globals
  sets—fixing `WeakRef` missing at compile time and 12 standard JavaScript
  globals (including `TypeError` and `structuredClone`) missing at runtime—in
  the experimental subpath `@archimancy/core/runtime-allowed-globals`, backed
  by genuinely immutable frozen arrays and a frozen `ReadonlySet<string>`
  facade, and kept off the `@archimancy/core`, `@archimancy/archimancy`, and
  `@archimancy/archimancy/operator` root barrels (#120, #122).
- Added multi-tenant CloudNativePG cluster support to `archimancy outbox
  retry-refused` and `archimancy operator {bootstrap,break-glass,revoke}` via
  `--cluster-namespace <namespace>` (defaulting to `--namespace`), added
  `--database-secret <name>` and `--secret-key <key>` parity on `operator`
  commands (failing closed when used without `--context`), added a sanitized
  `404` hint suggesting `--database-secret`, and clarified `--namespace` help
  text as the namespace of the application and its database Secret (#121, #122).
- Exposed verified Rivet `v3.1.3` storage tuning knobs `maxColdReads`
  (`RIVET__STORAGE__MAX_COLD_READS`, `u32 >= 1`, omitted leaves Rivet's
  built-in default `64` untouched), `blockCacheBytes`
  (`RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES`, positive safe integer
  `>= 1`), and `metaCacheBytes`
  (`RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES`, positive safe integer
  `>= 1`) across `ApplicationAwsPlatformRivet`, `RivetPlatformSpec`, and
  `RivetControlPlaneOptions`, overriding the memory-scaled defaults when
  explicitly configured (#123).

### Upgrade

- **Internal allowed-globals subpath (`#120`, `#122`):** The shared
  runtime-globals constants (`APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS`,
  `APPLICATION_RUNTIME_STANDARD_GLOBALS`, and
  `APPLICATION_RUNTIME_INTRINSIC_GLOBALS`) are exported only from the
  experimental subpath `@archimancy/core/runtime-allowed-globals`, not from
  `@archimancy/core`, `@archimancy/archimancy`, or
  `@archimancy/archimancy/operator`.

## v0.1.8

- Fixed first-pass `bindEksProductWorkloads` ignoring `connection.databaseEndpoint`
  when `bindings.databases[].workloads` is empty, restoring
  `ARCHIMANCY_POSTGRES_READ_ONLY=true`, `ARCHIMANCY_OPERATION_CATALOG_ACTIVATION=verify`,
  and `ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS=90` (while omitting
  `ARCHIMANCY_POSTGRES_POOLING=transaction`) for `'read-service'` workloads and
  preserving `'read-pooler'` transaction pooling, plus failing closed with
  `PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS` when local connections and product bindings
  disagree (#111).
- Granted `access: 'read'` on `archimancy_search_*` to query-only search gateways,
  emitted `readOnly: true`, and made `openPostgresApplicationSearchRuntime`
  standby-safe and non-crashlooping on cold starts
  (`ARCHIMANCY_POSTGRES_READ_ONLY=true`, lazy re-read,
  `SEARCH_INDEX_NOT_INITIALIZED`, `SEARCH_RUNTIME_READ_ONLY`) (#112).
- Removed the unwired `reviveSuperseded` option from
  `activateApplicationOperationCatalog` (`@archimancy/deployment-alchemy`) (#113).
- Added the `archimancy_event_outbox_deliverable_by_partition` partial index
  `(partition_key, created_at, id) WHERE published_at IS NULL AND refusal IS NULL`
  and a two-stage bounded event-outbox poll probe with a `WITH RECURSIVE` partition
  skip-scan fallback (triggered only when a full Stage 1 probe yields zero eligible
  rows) so relays jump past large refused backlogs instead of scanning blocked rows
  (#114).
- Added bounded backoff retry (`[10s, 20s, 30s, 45s]`) to
  `scripts/published-release-orbstack-smoke.mjs` when `npm install` encounters a
  transient npm CDN `ETARGET` for the just-published Archimancy version, clearing
  temporary npm cache and install state between attempts while failing immediately on
  unrelated errors (#115).
- Fixed compiled runtime bindings for maintained-module private provider helpers
  (including `@archimancy/billing` `startSelfServiceCheckout`,
  `openSelfServicePortal`, `verifyWebhook`, `recordPaymentEvent`, and
  `syncBillingCatalog`) across compiled HTTP and workflow workloads: resolved active
  invocation bindings in `privateProviderOperation`, keyed `AsyncLocalStorage`
  provider scopes on `globalThis[Symbol.for(...)]` for cross-chunk safety, wrapped
  private provider operations in HTTP and workflow compilers, and inlined method
  presence checks for direct webhook authenticator serialization (#116).

### Upgrade

- **Removed `reviveSuperseded` option (`#113`):** The unwired `reviveSuperseded`
  option on `activateApplicationOperationCatalog` (shipped in `v0.1.7`) has been
  removed. Remove any caller passing `reviveSuperseded` before upgrading.
- **First-startup outbox index build (`#114`):** On first startup after upgrading,
  PostgreSQL builds `archimancy_event_outbox_deliverable_by_partition` per partition
  without `CONCURRENTLY`, acquiring a `SHARE` lock per partition and blocking outbox
  writes while building on a large `archimancy_event_outbox` table. Plan upgrade
  timing accordingly on high-write deployments.

## v0.1.7

- Tightened the `draining` operation-catalog check (`anonymousAccessStillEnabled`) to
  compare `authority.checks` (subset) and structural `transports` bindings so added
  checks or mutated/removed transport bindings fail closed immediately on draining
  pods while additive bindings and removed checks remain zero-downtime (#105).
- Updated `ApplicationOperationCatalogActivation` (`@archimancy/deployment-alchemy`)
  to revive equal-intent catalog drift cleanly without weakening `assertIntentMayRevive`
  in `@archimancy/operations` or downgrading `output.sequence` on subsequent no-op
  deploys (#106).
- Updated `reconcileStaticAuthorityManifest` (`@archimancy/operations`) to
  automatically expand active `application-role-bootstrap:<roleId>` grants when a
  declared role gains new permissions, failing closed on manual revocation, expiry,
  mixed expiries, mixed grant-ID prefixes, narrowed scopes, break-glass leases, and
  standalone grants (#107).
- Added the bounded, safe-by-default `archimancy outbox retry-refused` operator CLI
  command and `@archimancy/archimancy/outbox-refusal` (`retryRefusedEventOutbox`),
  unified transient event-log provider error keys in
  `@archimancy/archimancy/event-log-refusal` (shared with `@archimancy/runtime-rivet`),
  and extracted shared CNPG primary-only database tunneling in `@archimancy/cli`
  (#108).
- Added optional `onPartitionArchived` hook on
  `archivePostgresCommandBookkeepingPartitions` and wired the generated command
  processor to run `maintainPostgresCommandBookkeeping({ requireArchive: true, daysAhead: 0 })`
  after each partition's archive receipt commits so expired bookkeeping partitions
  reclaim disk space incrementally rather than waiting for the entire archive pass to
  finish (#109).

### Upgrade

- **Bootstrapped role holders (`#107`):** Bootstrap holders who had already dropped
  out of a role before `#107` (due to missing permissions added in earlier deploys)
  must re-run `bootstrapRole` (`archimancy operator bootstrap`) once to top up their
  prior missing grants.
- **Operator authority CLI (`#108`):** Operator authority commands now refuse
  `--context` when `DATABASE_URL` is set (preventing accidental writes to the wrong
  database) and tunnel strictly to the primary CNPG pod.

## v0.1.6

- Removed the stale `EventLog.jetStream` lakehouse warning and synced five-primitive
  authoring documentation and skill guidance (#83).
- Classified transient Rivet provider errors (including `namespace.not_found`) as
  retryable instead of permanently refusing outbox partitions, rewrote outbox polling
  with `refused_floors` and materialized candidates, and added the partial index
  `archimancy_event_outbox_deliverable` while retiring
  `archimancy_event_outbox_pending` (#84).
- Added bounded `archimancy_actor_receipts` pruning with an idempotent `recorded_at`
  migration, index-backed ordering, and `maxRetainedReceipts` / `receiptRetentionMs`
  configuration on `RivetHostOptions` (#85, #93).
- Updated `.github/workflows/deploy.yml` to extract only the tagged version's section
  from `RELEASE_NOTES.md` when creating GitHub Releases (#86).
- Added `{ live?: boolean; staleTimeMs?: number }` subscription control on
  `@archimancy/client` and `@archimancy/react`, including dynamic stale-refresh timer
  rescheduling when a live subscriber's `staleTimeMs` changes (#87, #99).
- Scoped `execution.editModels` per standalone `Model.edit(...)` and
  `Model.insert(...)` callback, lowering unnecessary exclusive locks to shared locks
  on read-only references, preventing read-then-insert deadlocks on handler-mutated
  models, and failing closed on `@/`, `~/`, `#`, and `~` path aliases (#88, #100).
- Added verified `postgres@3.4.12` closed-socket patch support, narrowed workspace
  `postgres` dependency ranges to `"3.4.9 || 3.4.11 || 3.4.12"`, and failed closed
  with `OWNED_DEPENDENCY_PATCH_VERSION_UNSUPPORTED` or
  `OWNED_DEPENDENCY_PATCH_HUNK_MISMATCH` on unsupported versions or drifted patch
  targets (#89).
- Retained the latest 2 generations of shared compiler chunks via atomic manifests
  across rebuilds (#90).
- Completed the Ory Kratos v26.2.0 `422` recovery-to-settings password-reset flow,
  `selfServiceUiPaths` propagation, browser-reachable `publicUrl` preservation, and
  per-IP/email rate limiting; `recovery` remains opt-in (`false` by default) (#91).
- Added declarative CNPG `readService` and `readPooler` (`type?: 'ro' | 'r'`,
  requiring `instances >= 3` for `'ro'` and `instances >= 2` for `'r'`), joint
  connection budgeting, standby `ARCHIMANCY_POSTGRES_READ_ONLY='true'` safety, and
  `readOnly: true` operation authority (`SET TRANSACTION READ ONLY`) (#92).
- Stabilized the `local-native-admission-observation-sink` reservation test I/O budget
  (#94).
- Added server-side PostgreSQL feed query cancellation on client disconnect (`499`)
  or server `requestTimeoutMs` (`504`) via `query.cancel()` and PgBouncer-safe
  transaction-local `statement_timeout` (#95).
- Reclaimed terminal workflow execution tables (`archimancy_wf_step_blobs`,
  `archimancy_wf_signals`, `archimancy_wf_children`, `archimancy_wf_children_settled`,
  `archimancy_wf_parent`) synchronously on completion with outside-transaction
  `VACUUM`, keeping zero default volume alarms; `completedRunRetentionMs` metadata TTL
  remains opt-in (`false`) (#96).
- Fixed compiled-runtime closure validation for model command handlers and hoisted
  command-handler closure checking (`APPLICATION_COMMAND_HANDLER_CLOSURE_INVALID`)
  into `archimancy compile` (#97).
- Added sharded `EventLog.rivet` configuration (`shards`, `drainLegacyStream: true`,
  `consumerLag.legacy`, propagating `lanes`) and batched outbox publishing
  (`appendBatch` / `publishBatch`) (#98).
- Added opt-in lean command-result mode (`recordSnapshot: false`) with typed
  snapshot-less replay and fail-closed migration-recovery validation (#101).
- Made `archimancy operator bootstrap`, `revoke`, and `break-glass` strictly
  catalog-non-mutating (`createApplicationOperatorAuthorityAdmin({ schemaMode: 'verify' })`),
  set `catalogActivation: 'verify'` on deployment receipts, added artifactless
  `--context` / `--namespace` / `--application` CNPG primary auto-tunneling, and
  matched canonical `(kind, issuer, subject)` identity tuples in `sameIdentity()`
  (#102).
- Allowed incumbent serving pods running a `draining` operation catalog revision to
  continue serving anonymous queries and intakes seamlessly during rolling deploys
  (zero extra steady-state queries and `readOnly: true` standby compatible) while
  failing closed if the active catalog revokes or narrows anonymous access or retires
  the revision (#103).

### Upgrade

- **Outbox polling partial index (`#84`):** On first startup after upgrading,
  `archimancy_event_outbox_deliverable` is built per partition, acquiring a `SHARE`
  lock while indexing.
- **Actor receipt retention (`#85`, `#93`):** Operation-id replay in
  `archimancy_actor_receipts` is now bounded to **7 days / 1,000 receipts per actor
  key** by default (configurable via `maxRetainedReceipts` and `receiptRetentionMs`
  on `RivetHostOptions`).
- **CNPG standby parameters and read-endpoint authority (`#92`):**
  (1) `hot_standby_feedback=on` and `max_standby_streaming_delay=120s` now apply to
  every CNPG cluster, not only clusters with read endpoints; (2) read-endpoint gateways
  record no authorization audit rows (allowed or denied) and observe grant revocations
  after replica lag.
- **Feed query cancellation (`#95`):** Callers with a shorter `timeoutMs`, or a
  single feed page exceeding `requestTimeoutMs`, are now cancelled and rolled back
  instead of running to completion.
- **Terminal workflow execution table cleanup (`#96`):** Terminal workflow execution
  tables — including failed runs' step data — are now deleted synchronously on
  completion with no opt-out.
- **Sharded `EventLog.rivet` cutover ordering (`#98`):** Legacy-first priority during
  `drainLegacyStream: true` shard cutover does not guarantee per-partition ordering
  across overlapping legacy and sharded writes.
- **Lean command-result rollout order (`#101`):** Roll out code supporting
  `recordSnapshot: false` before enabling it; switching `recordSnapshot` back to
  `true` or replaying a `NULL`-snapshot row on older pods throws
  `archimancy-command-result-snapshot-missing`. Binding a `recordSnapshot: false`
  command handler to migration backfill is rejected at validation time with
  `COMMAND_RESULT_SNAPSHOT_REQUIRED_FOR_MIGRATION_RECOVERY`.

## v0.1.5

- Added declarative Ory Kratos courier SMTP configuration (`spec.identity.courier.smtp`
  projected via ExternalSecret into `COURIER_SMTP_CONNECTION_URI` `secretKeyRef`,
  `--watch-courier`, `reloader.stakater.com/auto: 'true'`, and
  `PRODUCT_IDENTITY_COURIER_INVALID`), an end-to-end email verification code flow
  (`<AgenticIdentityFlow />` from `@archimancy/start-agentic/react`, HTTP `404`
  `flow_disabled`, same-origin continuation URLs), honest account UI copy, and opaque
  UUID hiding in user-facing session displays. Password recovery is opt-in (defaults
  to `false` even when SMTP is configured), is not yet complete end to end (the
  post-code continuation and set-password step are not yet wired), and should be left
  off (#78).
- Updated Rivet 3.1.3 storage, compaction, alarm, and idle-close defaults
  (`SHORT_IDLE_CLOSE_MS=60000`, `VOLUME_IDLE_CLOSE_MS=300000`,
  `VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS=300000`, `L0_MAX_SSTS=48`, CPU-aware
  `MAX_CONCURRENT_COMPACTIONS`, `ALARMS__MAX_OPERATIONS=64`, and
  `UNFLUSHED_BUDGET_BYTES=128 MiB` in `file-system` mode), continuous monotonic cache
  scaling up to `1.5 GiB` / `128 MiB` on `>= 4Gi` pods, memory-scaled
  `MAX_WORKER_OPEN_VOLUME_BYTES`, and reserved/`valueFrom`-protected `extraEnv` (#79,
  #80).
- Bound Rivet engines to a dedicated `ServiceAccount/<name>` across both `s3` and
  `file-system` modes and failed closed when `createServiceAccount: false` omits
  `serviceAccountName` (#72, #74).
- Extended Archimancy's owned `postgres` closed-connection/codec patch (`nextWrite`
  null-socket fix) to `postgres@3.4.11` (#77).
- Coalesced `@archimancy/client` active `POST /queries/multiplex` restarts (50ms
  debounce) and advanced steady `keepalive` cursors silently without triggering
  unnecessary React re-renders (#81).
- Restored safe per-pass and exclusive-family shared-chunk pruning in
  `@archimancy/compiler` (#73).
- Fixed `deploy.yml` so `create-release` runs after `verify-published` on tag pushes
  with least-privilege `verify-published` permissions (#71), made request-deadline and
  loopback-port-cooldown tests deterministic (#75), and deduplicated the transient
  PostgreSQL/PgBouncer error classifier in `@archimancy/runtime/postgres-schema` (#76).

### Upgrade

- **Dedicated Rivet `ServiceAccount` (`#72`):** Existing `file-system` Rivet engines
  roll once onto a dedicated `ServiceAccount/<name>`.
- **`createServiceAccount: false` validation (`#74`):** Setting
  `createServiceAccount: false` without an explicit `serviceAccountName` is now
  rejected in both `file-system` and `s3` modes (previously `0.1.4` allowed `s3` to fall
  back to the default name).
- **Kratos courier flow defaults (`#78`):** When `spec.identity.courier.smtp` is
  configured, email `verification` defaults to `true` while password `recovery` defaults
  to `false` (opt-in; not yet complete end to end and should be left off). Enabling
  either flow without `smtp` fails closed with `PRODUCT_IDENTITY_COURIER_INVALID`.
- **Rivet StatefulSet rollout (`#79`, `#80`):** Updated Rivet engine default storage,
  compaction, alarm, idle-close, cache, and `MAX_WORKER_OPEN_VOLUME_BYTES` environment
  variables roll existing Rivet StatefulSets once on upgrade.
- **Multiplex `keepalive` cursor semantics (`#81`):** `getSnapshot().cursor` in
  `@archimancy/client` now stays at the last published value across steady `keepalive`
  events (the live transport cursor still advances internally for reconnects and
  `dehydrate()`).
- **Exact `effect` peer dependency (unchanged from `0.1.4`):** Deployment consumers
  continue to require `effect@4.0.0-rc.110` exactly for `alchemy@2.0.0-beta.74`
  compatibility (Yarn users must declare `effect@4.0.0-rc.110` explicitly).

## v0.1.4

- Added Ory Kratos v26.2.0 post-OIDC callback missing-trait registration completion
  (`active: "oidc"`), auto-populated `provider`, and pre-filled non-secret
  `initialValue` seeding across `@archimancy/identity`, `@archimancy/identity-ory`, and
  `@archimancy/start-agentic` (#68).
- Hardened Rivet deployment defaults and restart recovery: ensured `file-system` storage
  log and object directories exist before engine startup on fresh empty PVCs (#61), set
  `file-system` and `s3` SlateDB cold-store cache and background cold-read defaults
  (`RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES`,
  `RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES`,
  `RIVET__STORAGE__MAX_BACKGROUND_COLD_READS`) (#64), scaled cold-store block and meta
  cache budgets proportionally to Kubernetes `resources.limits.memory` (#66), and
  retried transient deferred schedule registrations after Rivet engine restarts
  (handling `DOMException` prototype getters from `AbortSignal.timeout()` and scoping
  deferred retries to transient errors) (#62).
- Improved PostgreSQL startup reliability: added bounded exponential-backoff retry for
  transient PostgreSQL/PgBouncer startup and readiness errors (narrowing `08P01` retries
  to transient PgBouncer login, connect, and backend-crash messages) (#60), and retried
  standalone `ApplicationOperationAuthorityRuntime.observe(...)` on transient PostgreSQL
  startup errors while preserving transactional rollback semantics (#69).
- Hardened packaging and release verification: pinned `peerDependencies.effect` to
  `"4.0.0-rc.110"` on published packages that depend on `alchemy@2.0.0-beta.74` or
  `typekro@0.54.0` (#63), updated release verification to poll npm install packuments
  (`Accept: application/vnd.npm.install-v1+json`) with `AbortSignal.timeout` (#63), and
  added an isolated least-privilege (`permissions: { contents: read }`,
  `persist-credentials: false`) pre-publish clean `npm install` tarball smoke gate
  before `publish-npm` (#67).

### Upgrade

- **Exact `effect` peer dependency (`#63`):** External consumers require
  `effect@4.0.0-rc.110` exactly (other `effect` versions fail npm resolution with
  `ERESOLVE`; Yarn users must add `effect@4.0.0-rc.110` explicitly).
- **Rivet StatefulSet rollout (`#61`, `#64`, `#66`):** Updating the Rivet startup
  directory wrapper and memory-scaled SlateDB cold-store cache environment defaults
  rolls the Rivet StatefulSet on upgrade.

## v0.1.3

- Added `/__archimancy/v1/readyz/local` with a once-per-process initial remote dependency
  convergence latch, synchronous local capability observations, and single-flight
  rate-limited background remote refresh so transient remote restarts do not deregister
  healthy application host pods (#54, #57).
- Tightened Kubernetes `Deployment` rollout readiness evaluation (`observedGeneration`,
  `updatedReplicas`, `unavailableReplicas`, `ProgressDeadlineExceeded`) with kro-safe
  CEL (#23, #34), raised default Node HTTP `keepAliveTimeout` to `65s` and
  `headersTimeout` to `66s` with Vite 8 + Nitro build verification (#29, #36), added a
  `--skip-app-build` target namespace mismatch guard (#41), returned HTTP `404` for
  missing published storage objects (#32), and deduplicated `Server-Timing` headers (#20).
- Expanded AWS EKS and Karpenter deployment controls: opt-in Route 53 `ALIAS` management
  on `publicIngress.dns` (#17), Kratos self-service flow `ui_url`s and OIDC
  `nameTraitKey` compile-time schema validation (#18), opt-in
  `publicIngress.identityIssuer: 'internal'` for cross-product machine grants (#45, #52),
  `iamPermissionsBoundaryArn` pass-through (#13), exact per-client cross-product reader
  IAM scoping (#16), opt-in `envoyGateway.publicGateway` on `split-horizon` clusters with
  `externalDns: 'gateway-tlsroute'` and verified `extraDnsZones` (#40),
  `karpenterSpotPool.kubelet.registryPullQPS` and `registryBurst` on AL2023 (#55),
  omitted `karpenter.sh/capacity-type` spread for `resilience.preferStable.workloads`
  (#56), opt-in S3 bucket `versioning`, Rivet `diskCacheBytes`,
  `memtableFlushThrottleMs`, `autoProvisionPartitions`, and `balancingEnabled`, ECR
  `protectedMaxImages` (#22, #43, #48), and optional `autoscaling/v2` HPA `behavior` (#47).
- Hardened PostgreSQL, outbox, Rivet, workflow, compiler, and local-native runtime paths:
  `archimancy_position_model_changes()` partial index and frontier singleton self-heal
  (#12, #31), command-outbox relay latency fix and duplicate outbox payload removal
  (#37, #44), Rivet runner pool idempotent `drain_on_version_upgrade` reconciliation,
  replay revision diagnostics, wake-up confirmation flags, and non-blocking bounded
  child-cancel drain (#28, #30, #38), workflow delivery-proof `NonRetryableError` and
  durable orphan-schedule pruning (#26, #27), same-file
  `application.include(module(...))` query bundle lowering (#24), secondary
  `commandHandler.transaction.models` write grants (#46), and local-native lease retry
  scaling, per-step observation I/O timeout budgeting, and detached observation sink
  shutdown draining (#42, #51, #53).
- Hardened CI and release pipelines: zero workspace runtime SCCs, 6-shard scoped CI and
  typecheck, npm CDN propagation wait-loop, internal `peerDependencies` validation, and
  a fail-closed `main`-CI release gate (#11, #15, #19, #21, #25, #33, #39, #50).
### Upgrade

- Deploys declaring `resilience.podDisruptionBudgets` whose pod selector overlaps a
  compiler-emitted PDB now fail closed with `PRODUCT_RESILIENCE_DUPLICATE_PDB`
  (#14, #35).
- Unsupported keys on `autoscaling.behavior`, `scaleDown`, or `scaleUp` (such as
  `policies`) now fail closed with `HPA_BEHAVIOR_INVALID` (#49).
- First start creates a partial index on `archimancy_model_changes`, which takes a
  PostgreSQL `SHARE` lock that blocks writes while the index builds, and tightens
  `autovacuum` defaults (#12).
- Cross-product outbound machine-client reader IAM grants are narrowed from broad
  prefix wildcards to exact per-client SSM Parameter Store / Secrets Manager ARNs (#16).
- `archimancy_command_outbox.payload` is now written as JSON `null`; envelope data
  continues to live in `archimancy_command_outbox.envelope` (#44).
- Emitted `application-host` Kubernetes `Deployment` `readinessProbe` moves from
  `/__archimancy/v1/readyz` to `/__archimancy/v1/readyz/local`, gated on one initial
  full dependency convergence per process (#54, #57).

## v0.1.2

- Gated AWS ALB `IngressClass` creation behind `createIngressClassResource: spec.albIngress === true`
  and restricted `product.identity-routes` `extraHostnames` to CDN-only routing (#7).
- Aligned `publicIngress` Ory Hydra `urls.self.issuer`, `urls.self.public`, and
  `bindings.identity.hydra.publicUrl` with explicit `PRODUCT_PUBLIC_INGRESS_MACHINE_GRANT_CONFLICT`
  validation when conflicting machine grant settings are declared (#9).
- Added generic `publicIngress.routes[]` companion ALB `IngressGroup` routes with scoped
  `NetworkPolicy` support (#9).
- Aligned internal `@archimancy/*` `peerDependencies` and private workspace manifest pins
  to `0.1.2` across `@archimancy/operations-ui`, `@archimancy/archimancy`,
  `@archimancy/billing`, `@archimancy/notifications`, `@archimancy/runtimes`,
  `@archimancy/web-search`, `@archimancy/devices`, and `@archimancy/runtime-satellite`.
- Fixed CI Playwright Chromium installation for diagram checks and transitively affected
  browser test packages, and raised `NODE_OPTIONS` heap limit on `typecheck-and-lint` (#8).

## v0.1.1

- Added federated Ory Kratos OIDC deployment plumbing with JSON-safe `toJson`
  ExternalSecret templating, strict `secretPath` validation, custom Secrets Manager
  and SSM Parameter Store IAM grants, `mergePolicy: 'Replace'` on aggregate OIDC
  secrets, eager sign-in flow initialization, `?flow=` callback recovery with
  query-parameter cleanup, and safer `kratosIsOidcTraitCompletion` detection.
- Added per-database PgBouncer pooler cap overrides with aggregate PostgreSQL
  `ALTER DATABASE ... CONNECTION LIMIT` enforcement (including explicit `-1` reset
  when overrides are removed), clamped omitted `defaultPoolSize` to the smallest
  overridden database cap, and rejected unsupported per-database `defaultPoolSize`
  overrides explicitly.
- Added Rivet actor runtime and EventLog deployment wiring on EKS products and
  backend-before-web component-level rollout ordering.
- Added first-class AWS ALB public Ingress support for EKS products with opt-in
  AWS Load Balancer Controller IAM permissions, workload `preferStable` lowering,
  label-selector-validated PodDisruptionBudgets, and scoped ALB NetworkPolicies.
- Added satellite `TLSRoute` passthrough exposure on Envoy Gateway listeners with
  internal NLB port guards and broker hostname normalization.
- Upgraded `typekro` from `0.51.1` to `0.54.0` (widening `@archimancy/celld-operator`
  peer range to `>=0.51.1 <0.55.0`), retaining `alchemy@2.0.0-beta.74` and
  `effect@4.0.0-rc.110` to stay aligned with `typekro@0.54.0`'s pinned cohort.
- Added deterministic affected-package CI scope resolution (`scripts/resolve-ci-scope.mjs`),
  concurrency cancellation, and Bun install caching in `.github/workflows/ci.yml`,
  plus explicit `v0.1.x` release gating in `.github/workflows/deploy.yml`.
- Added Standard-tier AWS SSM Parameter Store `SecureString` support across workload
  Postgres roles, identity keys, machine clients, declared app secrets, and platform
  Postgres installations (with SecretStore VAP support for `ParameterStore`, KMS
  encryption grants on tenant setup, `OAuth2Client` secret-source metadata stamping,
  and producer-store resolution for cross-product machine client secrets).
- Hardened Rivet storage and placement defaults: bounded S3/file-system RAM and
  retention settings, `disk_cache_bytes=0` on file-system cold stores, coalescing and
  compaction defaults, configurable `logDirectory`, `autoProvisionPartitions`,
  `storeMaxFlushStaging`, and `storeMaxFlushUploads`, and explicit `null`-pruning of
  dropped managed `nodeSelector` keys on merge-patch updates.
- Added NAT instance `availabilityZone` pinning and ENI ordering, EnvoyProxy replica
  and resource sizing, request-only CPU/memory right-sizing, `layout.streams` and
  `layout.http` deployment sizing keys, CNPG `immediateCheckpoint` backups, `batch/v1`
  Job readiness gating with Failed Job replacement, `applicationAwsKroProvider` wiring,
  and shared `direct.shared.clickhouse-operator` ownership across analytics backends.
- Added 3-tier framework teardown (`archimancy destroy --mode safe|unsafe|nuke`),
  content-addressed ECR skip-if-present builds with `--force-rebuild`, active-tag-
  preserving ECR lifecycle policies with `IMMUTABLE_WITH_EXCLUSION` and `live-*`
  digest tagging, read-only object support on queries/views/gateways, verified
  OAuth 2.1 MCP caller admission, `/__archimancy/` webhook routing, bound analytics
  model handles, out-of-lock feed retention, query-budget PostgreSQL cancellation,
  and a `nextWrite` null guard in the PostgreSQL closed-query client.
- Added a runnable Effect Contracts provider example and test under
  `docs-site/examples/learn/concepts/effects-and-unknown-outcomes/`.

## v0.1.0 (preview)

v0.1.0 is the first release of Archimancy. Archimancy replaces Applik8s: it is a
new framework with its own packages (`@archimancy/*`), CLI (`archimancy`), starters
(`bun create archimancy`) and Rust crates, and it is not an upgrade of an Applik8s
installation. It ships everything built on the unpublished 0.9 engineering line.
The user-facing summary is in the docs changelog
(`docs-site/src/content/docs/reference/upgrade/changelog.mdx`).

- An admitted Namespace teardown may now remove the Namespace's own unclaimed
  contents. TypeKro deletes the Namespace's PersistentVolumeClaims after the
  Namespace; each delete is bound to the live object's UID and resourceVersion, an
  already absent one is skipped, and the teardown fails closed without a live reader.
  Claimed resources, other namespaces and apply operations still fail closed.
- A managed SearXNG engine selection (`engineNames`) now enables each selected engine.
  Before, an engine the image ships disabled stayed disabled and the search service
  had nothing to query.
- The Agentic Start Developer assembly now takes `providers.webSearch.engineNames`
  from the installation. Before, it built the managed SearXNG deployment from fixed
  settings, so an installation's engine selection never reached the search service.
- The bounded HTTP source retriever now connects. Its pinned-address lookup answered
  only the single-address callback, but Node and Bun ask for every address
  (`{ all: true }`) when they race address families, so every retrieval failed with
  "Invalid IP address: undefined". Pinned requests in the retriever, the network
  egress fetch and the HTTP effect runtime now share one `pinnedAddressLookup` from
  `@archimancy/runtime/network-address` that answers both shapes.

The engineering log of the unpublished 0.9 line follows.

- While a resync whose snapshot names `since` runs, a poll now alternates a live delta
  page and a snapshot page. It used to follow the deltas until they caught up before
  continuing the snapshot, so a delta backlog longer than one request could keep the
  snapshot from advancing indefinitely. Once the deltas catch up, the snapshot takes the
  rest of the request as before.
- Release notes now merge without conflicts. Git merges `RELEASE_NOTES.md` with
  `merge=union`, so two branches that each add an entry keep both. New entries are list
  items under the header comment, because union merging drops the blank line between two
  added paragraphs and would run them together; `check:docs-consistency` refuses any other
  form there.
- A command that finishes no longer waits for every other open command of its
  application to release its catalog reference. The release ran in its own transaction
  and took the application's catalog lock exclusively, the mode only catalog writes
  need, so under load each release queued behind every command transaction holding the
  lock shared and each one after it queued behind the release. A reference row written
  on its own now takes the lock shared, like the pin taken in a command's transaction:
  it waits for catalog writes, not for other commands.

A feed now refuses a NUL character in an item key, an entity, a cursor, a reset reason or
a resync `since`, with `APPLICATION_FEED_SHAPE_REFUSED` and a rule naming the field. Feed
stores persist these values as text, and PostgreSQL text cannot hold NUL, so the PostgreSQL
store used to fail with SQLSTATE 22021 while the deterministic store accepted the same value.
The runtime now checks where it computes the value, so every store behaves the same.

A failed `applik8s build` now prints the compiler's diagnostic as its own line,
`<CODE>: <message>`, instead of appending it to the runner's command line, and a
product deploy's `PRODUCT_APPLICATION_COMPILE_FAILED` names the compile diagnostic it
failed with (also kept as the error's `cause`).

Public stream retention no longer holds up producers. It used to take the stream's commit
lock, the one every append takes, and then count back over the whole stream to find the
message-cap cutoff, so one call could hold every append to that stream for seconds while
deleting nothing. Retention now runs under its own per-stream key, skips the cap count when
the stream's sequence span shows it cannot be over the cap, bounds the count by a time
budget when it can, and still deletes at most one batch per call. A replay page reads its
rows and its retention floor in one statement, so it sees a deletion and the floor it raised
together. Calls slower than one second log `applik8s-stream-retention-slow` at debug level.
Retention of events with no context digest no longer fails on the context floor.

Local process output now redacts only values declared secret: database
connections, credentials and tokens. Provider settings (engine kinds, names,
namespaces, pools, endpoints, buckets, issuer URLs), including provider-private
settings, are declared non-secret and stay readable, so a setting such as an
engine name no longer blanks every occurrence of that word in logs and errors.
A secret URL whose only credential is its password shows with just the password
redacted (as written and decoded); a secret URL with a query or fragment, and
any other secret, is still redacted whole.

Because configuration is printed, a secret can no longer be declared as one.
Provider-private configuration, external runtime-only settings and the literal
environment of in-process provider bindings refuse, with
`CONFIGURATION_SECRET_SETTING`, a setting whose name contains a secret word
(secret, token, password, credential, API key, access key, private key, so also
names such as `..._TOKEN_URL` and `..._ACCESS_KEY_ID`), a value with a
credential shape, a URL with a user password, and a URL-typed value with a
query or fragment. Declare such a value with `secret.env(...)`. A secret URL is
also redacted whole when its username is not a role the framework issued.

An event the event log refuses permanently no longer blocks the event outbox.
Before, the relay retried the refused event forever: the events behind it were
never published, and the command outbox relay, which runs after it in the same
loop, never ran. Now the relay records the refusal on the event's
outbox row (new nullable `refusal` column on `applik8s_event_outbox`, added on
startup), logs `applik8s-event-outbox-refused` with the code, holds the later
events of its partition (the outbox row's `partition_key`: Kinesis's partition
key, and the partition token of the NATS and Rivet subjects), and keeps publishing every other partition.
An event written to a held partition is held too. The command processor reports
`degraded` with reason `event-outbox-refused` and `refusedEvents` and
`heldEvents` counts until every refusal is handled, and `observePostgresOutboxLag`
reports both apart from `pendingEvents`. A refused event stays undelivered and
retained until an operator acts: `listEventOutboxRefusals` (each with its held
count), `countEventOutboxRefusals`, `replayEventOutboxRefusal` (delivers it under
its original id once the cause is fixed, then the held events in order; refused
again, they stay held) and `dismissEventOutboxRefusal` (settles it undelivered
and releases the held events) on the operations authority runtime, or
`PostgresApplicationEventOutboxRefusalRepository` directly. Transient failures
are retried in order as before.

A command whose event log refuses it permanently now fails at once instead of
waiting 120 seconds and reporting "did not produce a durable result". Event-log
providers reject such publications with `ApplicationEventLogRefusalError` (new
entrypoint `@applik8s/applik8s/event-log-refusal`), whose
`code` names the cause (`applik8s-eventlog-binding-invalid`,
`-stream-incompatible`, `-stream-mismatch`, `-stream-missing`,
`-authorization-refused`, `-permission-refused` or `-message-refused`); NATS,
Kinesis and Rivet derive it from their own error taxonomies. The refusal is
recorded on the command's outbox row (new nullable `refusal` column, added on
startup), the call fails with `ApplicationTaskOperationFailedError` and
`failure: 'event_log_refused'`, and an HTTP route returns `500` with
`event_log_refused`. The outbox relay records a refusal it meets the same way
and moves on to the next row instead of retrying the refused one forever. A
retry with the same idempotency key publishes the command again. Transient
failures keep the bounded wait for the relayed result.

`applik8s studio branch` no longer reads its source database from
`DATABASE_URL`, which generated migration workloads also read with a different
meaning. Pass `--source-url` or set `APPLIK8S_STUDIO_SOURCE_URL`.

Runtime environment variables that no deploy target, supervisor plan or CLI
ever wrote are gone, and their defaults are now constants where they are used:
`APPLIK8S_INDEX_SYNC_INTERVAL_MS`, `APPLIK8S_KUBE_REQUEST_TIMEOUT_MS`,
`APPLIK8S_PROCESSOR_LEASE_TTL_MS`, `APPLIK8S_RIVET_EVENT_LOG_MODE`,
`APPLIK8S_SERVICE_NAME`, `APPLIK8S_EVENT_MAX_PAYLOAD_BYTES`,
`APPLIK8S_HATCHET_SCHEDULER_TOKEN_FILE`, `APPLIK8S_OPERATION_CATALOG_REVISION`
and `APPLIK8S_AUTHORITY_REVISION`. No default changed. The strict readiness
opt-outs `APPLIK8S_REQUIRE_EVENT_LOG_READY` and
`APPLIK8S_REQUIRE_WORKFLOW_GATEWAYS_READY` are also gone: a gateway reports
degraded, not unready, when the event log or a sibling workflow gateway is down.
Agentic Start admissions carry `<application>-catalog-v1` and
`<application>-authority-v1`; a test that set the revisions through the
environment now asserts those values.

A feed can complete each page. `page: { state?, complete }` runs `complete`
once per page (poll page, resync snapshot page or webhook delivery) inside the
page's transaction, after every item's `handle`, with the same models.
`handle` and `complete` receive `context.page`: one object per page with an
`id` and the `state` that `page.state()` created for it. A handler that
maintains counts or rollups accumulates there, and `complete` writes one
aggregate per key in sorted key order, so a page no longer edits a shared row
once per item or locks shared rows in item order. A throw from `complete`
rolls the whole page back, as a throw from `handle` does.

The AWS platform's shared Rivet engine follows Rivet's Kubernetes self-host
guide. `inCluster.rivet.replicas` defaults to 3, and more than one replica
needs `objectStorage` (file-system object storage is single-instance only).
Each instance owns a `log` volume and advertises its zone as `storage.zone`.
Instances run one per node, spread evenly across zones, with a one-at-a-time
disruption budget, and balancing is on. A NetworkPolicy admits the
unauthenticated peer port only from engine pods. `placement: { karpenterPool }`
puts the engine on one of `inCluster.karpenterPools`, off the stable nodes.
The default request is 1 vCPU and 3Gi (4Gi limit). Storage settings are Rivet's
defaults except the measured 3 s overload retry hint. The disk budgets and
retention limits now apply only with file-system object storage. The
namespace/pool Job is keyed to the object store, so a new store is configured
again. Renaming the volume template replaces the StatefulSet, which needs a
fresh object store.

`applik8s explain <code>` no longer prints generic advice for a code that has
no written guidance. It says `<code> has no written guidance yet.`, with the
owning package and the code's entry in the diagnostics reference. Guidance
belongs to the code's declaration in `@applik8s/compiler/diagnostics`;
`diagnosticAdviceForReason` returns `undefined` for a code without it, and the
new `publicDiagnosticRecord(code)` returns the registry entry. A diagnostic's
`documentation` is now its public reference URL, on the page of the package
that raises it, instead of a repository path, and `explain` no longer prints
source paths. The diagnostics reference lists codes with guidance first and the
rest with the message they are raised with.

`applik8s deploy --help` no longer lists `--runtime-entrypoint`, which the CLI
passes only to itself, and `applik8s dev --help` no longer lists
`--retain-only-transition`, which `dev` always refuses. Both are still parsed.

A managed agent's approval decider is the admitted principal.
`deliverApprovalSignal({ reviewId, approved, reason? })` no longer takes
`decidedBy`; it reads the principal admitted for the calling handler and
refuses a decision outside an admitted handler, or from an unauthenticated
principal, with `AGENT_CONTROL_APPROVAL_REQUIRED` before the review is
consumed. The result carries `decision: { reviewId, approved, decidedBy }`,
and an approval-gated tool receives `decidedBy` in its context.

An operation with `.requireApproval(...)` can no longer be an
`application.agent` tool. The agent calls it as its own service identity, so
nobody could approve the call; compiling refuses it with
`APPLICATION_AGENT_TOOL_APPROVAL_UNSUPPORTED`. Have the agent write a draft and
a workflow wait for a person's decision, or expose the operation over MCP.

A model name that an application and an included module both declare now
fails with both owners and their tables named, and the fix: rename the
application's model with `application.model(table, { name })`.

`encryptedBrowserProfileCheckpoints({ objects })` takes the application's
declared object store and resolves its runtime when a profile is saved, loaded
or deleted. Declared object stores gain `readVerified(...)`.

`ML.model(...)` requirements no longer accept `dataResidency`, which no
provider could check, and refuse any unsupported requirement.
`ML_ARTIFACT_INTEGRITY_FAILED`, which no prediction raised, is removed.

The local code workspace provider reports a busy workspace as `Workspace <id>
is in use by another run until <time>. Retry after that run ends or its lease
expires.`

An HTTP request whose worker stopped between admitting its command and
publishing it no longer leaves its `idempotency-key` stuck. Before, a retry
under that key waited 120 seconds and failed with "did not produce a durable
result", and kept failing for the 7-day replay window, because the admitted
command never reached the event log. Admission now writes the command to the
command outbox in the same transaction, and the command processor's outbox
relay publishes it when the worker did not, about 5 seconds after admission.
The worker still publishes its command at once, and the relay does not publish
it a second time. A worker whose event log refuses the publication now waits
for the relayed result instead of failing the request.

A retried HTTP request with the same `idempotency-key` now returns the first
result at once instead of waiting 120 seconds and failing with "did not
produce a durable result". This happened whenever the route's handler made
a new target id on each run (for example `Note.create({ id:
crypto.randomUUID(), ... })`), in the same process or after a restart. The
operation call keeps one command id per request key, and the event log had
already deduplicated that id, so the retry's new command was never
processed. A retry now finds the command first admitted under that id and
waits for its result. It publishes nothing and writes nothing. A retry whose
original command is still being processed, for example after the worker
stopped mid-request, waits for that command's result. Reusing a key for a
different request (method, route, parameters or body) now answers `409`
`idempotency_conflict` with the key in the body; before, a changed body
under the same key could hang or create a second record.

A generated query gateway now wires the Lakehouse runtime only for the
datasets its own queries use. Before, declaring any Lakehouse dataset (a
starter profile declares one) put the Lakehouse runtime, and for an
object-storage dataset the S3 client, into every gateway, whose Local bundle
then failed the location check. `@applik8s/applik8s/lakehouse-runtime` no
longer exports the authoring helper `createApplicationLakehousePublication`;
publications are declared with `Event.publish(...)` as before.

`applik8s dev` under Node no longer fails isolated application discovery with
"Expected a string, an ArrayBuffer, or a TypedArray to be returned for the
\"source\" from the \"load\" hook". The failure happened when discovery ran
in its Worker (no remembered or compiler-prepared discovery matched) inside a
Node process that had registered the CLI's TypeScript loader, as every Node
`applik8s dev` does. The Worker inherits that loader and adds a synchronous
hook to record its inputs, and the compiler's own `yaml` import is CommonJS
under Node, which Node's default loader hands on without its bytes. The loader
now supplies the bytes. Any application was affected on that path, including
a one-file program.

Pages a person opens use plain paths. Approval pages moved from
`/__applik8s/v1/approvals/<id>` to `/approvals/<id>`, and the account pages
are at `/account/login` and `/account/registration`. An application moves
them with `publicRoutes.approvalsPath` and `publicRoutes.accountPath`; the
framework passes the chosen bases to the IdentityProvider `handle` as
`context.approvalsPath` and `context.accountPath`, which
`createOryApprovalRoutes` and `createOryKratosAccountRoutes` follow when
given the context. An authored HTTP route under one of these pages fails
the build and names the option. Internal API endpoints are unchanged.

\`.requireApproval(...)\` builds on Local under \`IdentityProvider.deterministic\`.
Every request there is the deterministic principal, so the provider now
serves the framework's approval pages itself and the developer approves
their own call at \`/approvals/<id>\` without signing in. When
another profile's identity serves no HTTP, the profiles agree on none and
the existing build error still names the fix. The page logic moved from
\`@applik8s/identity-ory\` to \`createApplicationApprovalRoutes\` in
\`@applik8s/identity/server\`; \`createOryApprovalRoutes\` wraps it unchanged.

A server route can decide a signal. `Signal.decide(signalId, action, input)`
in an HTTP route handler decides one issued request as the principal the
route admitted; the decider is never part of the input, and the signal's
action grants and the request's `authorize` list still apply. The compiler
binds the call to the gateway that keeps the signal (the one serving a
subscription to it) and signs the route's admission for that exact request,
action and input. The route needs the signal exported with one
subscription. `decide` is now a reserved signal member, so an action can no
longer be named `decide`.

A person can sign in to Local's Ory stack in a browser. `@applik8s/identity-ory`
adds `createOryKratosAccountRoutes({ kratos })`, minimal sign-in and
registration pages over Kratos' browser flows at `/account/login` and
`/account/registration`, served from an IdentityProvider `handle`. Local's
Kratos configuration now sends browser flows to those pages on the workload
that serves the identity routes (it pointed at Kratos paths that Kratos does
not serve). `signIn` is optional in
`createOryHydraIdentityRoutes` and `createOryApprovalRoutes` and defaults to
the account sign-in page (`oryKratosSignInUrl`).

A journey whose `context.identity()` the adapter refuses is `blocked`, not
`failed`. A single-step workflow that exhausts its retries on Rivet fails with
`Workflow "<declared id>" failed after N attempts: ...` instead of naming the
internal step `execute`.

`applik8s dev` prints a compact view by default: one line per resource that
is created or updated, a `Done:` summary per apply, then Ready, the route
map and the processes the run spawned (kind and logical name, from the process
manifest). Alchemy reports each resource's final state again after it converges;
that repeat is no longer printed, so every transition appears once and
`Done:` counts each resource once. The application's own output is printed as
written; Applik8s runtime records on stdout, the deployment runtime's
informational logs, the build's artifact paths and TypeKro's emission warnings
(now also in the `dev` process itself, not only its build child) appear with
`dev --verbose`. Node's experimental-feature notice for `stripTypeScriptTypes`
is withheld only around Applik8s's own callback type erasure, in every process
that performs it; other warnings, and other callers' notices, are unchanged.

A provider or module published as its own package can carry callbacks:
route and event handlers, provider constructors and the module-local helpers
they call. The compiler treats an installed package that declares
`@applik8s/applik8s` (or `@applik8s/core`) in `dependencies` or
`peerDependencies` like the application's own code. Before, only the
application's package and `@applik8s/*` were compiled, so such a handler kept
unresolved helper names and a provider constructor failed with minified
identifiers. Packages that do not declare the authoring API stay untouched.

Workflow steps behave the same on Rivet and Hatchet. `retries: N` allows
N + 1 attempts on Rivet too (it allowed N + 2). The wait before retry n is
`factor ** n` seconds, capped at `retryBackoff.maxSeconds`; Rivet used to
ignore the factor and start at half a second. An attempt that exceeds
`executionTimeoutSeconds` is retried while retries remain and its
`context.signal` aborts; Rivet used to fail the step at once. On Rivet each
attempt and each retry wait is a recorded step, so `context.attempt` survives a
worker restart. `WorkflowEngine.rivet(...)` now declares the preview maturity
of `@applik8s/runtime-rivet`. The compiler finds the workflow registrar by its
binding rather than its local name, so `application.workflow.emitSignal(...)`
and a registrar alias under any name keep their signal operations.

Command bookkeeping writes less. The inbox, results, admissions, model
history, both outboxes and the public event stream are partitioned by day and
purged by dropping whole partitions after their window (replay 7 days, audit
30 days, published outbox 1 day, public stream 7 days or a stream's declared
`maxAgeSeconds`; `applicationCommandBookkeepingRetention` validates overrides).
An outbox partition with an unpublished row, and a stream partition an
unpublished outbox row refers to, is kept. The framework migration adopts an
existing unpartitioned table in place as one partition, copying no rows. Each
event is stored once: the public stream keeps the envelope without its payload
and the payload in its own column, and an event outbox row of a streamed event
keeps only a reference (the relay, causation check and satellite outbox read it
through `applicationEventOutboxSourceSql`). Model history keeps an insert's
object, a delete's object, and an update's changed fields only;
`readPostgresModelHistory` in `@applik8s/applik8s/processor-runtime` reads it
back, older full-snapshot rows included. `applik8s_model_transitions` is no
longer written or created (history is the record of a change). The authority
repository reads only records written since its cached snapshot when the
revision moves, and none while it is unchanged. Runtime and generated
PostgreSQL pools keep idle connections for 300 seconds
(`applicationPostgresIdleTimeoutSeconds`), so bursts minutes apart reuse them.
A model command is the batch: a nested operation inside `Model.edit(...)` or a
model command handler whose idempotency derives from that command writes no
inbox or result of its own; the outer command's one inbox row and result admit,
replay and roll back the whole batch. A nested operation that declares its own idempotency key still
records itself. Benchmark: `scripts/benchmark-write-amplification.ts`, results in
`benchmarks/write-amplification/`.

A decision model binds through `decisionModelProvider` in
`@applik8s/ml/decision-model`, independent of any one model. A model source
(`huggingFaceDecisionModel`, `directoryDecisionModel`,
`objectStoreDecisionModel`, with `createS3DecisionModelObjectStore` in
`@applik8s/runtime-s3`) supplies safetensors weights, config and tokenizer;
`resolveDecisionWeights` verifies every file digest, refuses weights without a
declared license and names the model by the digest of its files. A
`DecisionServingAdapter` maps the wire to one serving protocol and launches its
server over the local weights (`strandsDeciderServing` is the first); a model
with another protocol needs only a new adapter. The endpoint is a declared
binding: loopback http, in-cluster http or https. A decision's score questions
now carry their bin order on the wire (`levels`).

A typed webhook can answer its provider's ownership verification on its own
route: `verification: { style: 'query' | 'body', respond }`. With `query` the
route also answers GET on its path (for example a challenge in the query
string); with `body` the responder answers the POST confirmations it
recognizes and returns undefined for ordinary deliveries, which continue to
`authenticate`. The scheme computes the answer; the framework sends it with
status 200, `no-store` and `nosniff`, bounds it to 4 KiB, never logs it, and
maps coded refusals (`ApplicationWebhookRefusalError`: authentication failed,
unsupported event, invalid payload, invalid verification, not configured,
upstream unavailable) to fixed statuses. No second server is declared, so the
deployment places verification with the webhook's typed HTTP workload.

`@applik8s/webhook-schemes` provides the `WebhookScheme` capability, selected
per profile, whose secrets are provider credentials (Secret key references,
never values): `hmacWebhookScheme` (SHA-1/256/512, hex or base64, an optional
signed timestamp window, a query or signed-body challenge echo),
`ebayNotificationWebhookScheme` (the endpoint challenge and ECDSA signatures
with a paced public-key lookup), `awsSnsWebhookScheme` (signed subscription
confirmation and notifications from listed topics) and
`unconfiguredWebhookScheme` (refuses as not configured, 503). New schemes pass
`webhookSchemeConformance` from `@applik8s/webhook-schemes/conformance`.
`@applik8s/billing-stripe` now verifies `stripe-signature` with the same
HMAC primitive; its API and errors are unchanged.

Promoting a Drizzle model and recording a command, event, query, workflow or
other contract no longer builds its validators. The select, insert and update
schemas, the generated operation and lifecycle-event schemas, and each graph
contract's JSON Schema are built on first read and memoized, with the same
errors and messages. An application with 100 models now includes in about
0.4 s and 10 MiB instead of 5.9 s and 300 MiB. `command`, `event`, `stream`,
`workflow` and `entity` accept any schema as a getter (`get input() { return
type(...) }`), which stays deferred until the contract is first validated or
serialized. A contract schema that cannot be emitted is now refused when the
graph is serialized (compile), not when the contract is declared.

`ApplicationQueryClient` takes `staleTimeMs`. A server-rendered snapshot
younger than it is not read again when the page hydrates and mounts it, and a
subscription reset that only refuses the cursor waits until that age before it
re-reads. Pages that hydrate snapshot-only (anonymous) reads no longer repeat
every first-screen read right after hydration. [Query admission](docs/http-native-query-admission.md)

An HTTP route's `readOriginalWorkflowResult`, `lookupWorkflowStart` and
`recoverOriginalWorkflow` work inside the route again. Each refused every call
with "escaped its authenticated HTTP scope", because the check compared the
route context's admission, a fresh view on every read, by identity. The check
now uses the request's own scope.

Agentic Start generates a lean TanStack Start shell by default and adds only
the modules an application selects (`bun create applik8s app --module
integrations`). The selection is the tracked `modules` field in
`.applik8s-start.json`; `applik8s start update --apply` adds or removes a
module from it, installs its packages and writes its forward migration. A
removed module's tables stay until the product records an approved data
disposition, and `verified-empty` adds a guard that refuses the drop while any
row remains. The full product and research applications remain available with
`--example product` and `--example research`. [Start modules](docs/agentic-start-source-ownership.md#modules)

`applik8s dev --retained-output-budget-bytes` sizes both Local compilation
stages under the existing host ceiling. Commands without the option retain the
700 MiB default. [Local commands](docs/commands.md)

Immutable object stores can serve current publications over same-origin
GET and HEAD. The generated app host uses an internal native query for the
current grant, verifies the exact object bytes, and rechecks authorization
before sending the response. [Object publications](docs/object-publications.md)

Local can compile a provider's declared Secret reference before its host source
is available. A controller can bind the captured source after admission and
before startup. [Native credentials](docs/native-private-credential-projection.md)

A model handed bare to a helper the compiler cannot follow (`apply(Settings, item)` with an imported `apply`)
now binds with write access, as a model held in a captured record already did, so a feed page transaction
and the workload's PostgreSQL grant allow the helper's inserts and edits. It used to bind as a read, and the
grant refused the helper's write with 42501. The compiler's argument-capture marker now reaches the runtime:
a non-model value passed to such a helper stays out of the dependency graph, as documented.

Billing accepts metadata for recurring and seat-based plans and projects
canonical subscription state into Usage quotas. The selected Stripe
sandbox adapter validates test credentials at construction and supports
plan-first catalog sync, per-product subscription descriptors, and Managed
Payments Checkout. Signed HTTP webhooks can opt in to the verified subject
for scoped model operations.
Recurring plans can declare a scheduled promotion for new subscribers, with a
percentage or fixed discount for one, several or all billing periods, or a
free trial. The Stripe sandbox sync prepares coupons and promotion codes for
discounts. Checkout verifies the eligible price and applies the verified
discount or subscription trial.
Billing refreshes provider subscription state with a revision fence when
enabled. See [billing exact target and generation](docs/billing-exact-target-generation.md).

Shared EKS products can apply through their existing product profile using
published platform outputs and explicit AWS and Kubernetes authority. The
deployment publishes immutable images to the retained ECR repository and
orders PostgreSQL connection roles, migrations and grants before workloads.
Shared EKS products can opt in to per-project Kratos and Hydra by supplying
their identity schema. The product plan uses the platform's dedicated
PostgreSQL installations, retains Ory keys in Secrets Manager, and exposes
the public services through the internal Gateway.
EKS product definitions can also generate and retain a single projected Secret
field under the product’s Secrets Manager prefix.

Protected MCP servers support required roles and a maximum OAuth access-token
lifetime. They retain each dispatched attempt in the G7 audit before calling
the owning operation. Call approvals can show a bounded set of validated
input fields on the existing approval page.

An operation can declare exact standing-approval scopes. The placement checks
the operator and client, enforces the expiry and daily cap, and records each
admitted use before dispatch. Generated HTTP webhooks retain a seven-day window
of redacted failure observations.

PostgreSQL feed controls preserve checkpoints while paused and retain bounded
failure codes. A feed can explicitly admit scheduled maintenance deliveries
during a pause, so retention can continue.

Local source updates use Alchemy's normal diff to reconcile changed resources.
The serving revision stays Ready throughout candidate preflight. The Local
compiler host can set `proofDeadlineMs` for larger compiler-unit proofs.
Kubernetes deployment plans report the desired node delta once an apply has
recorded its revision. Query gateway rollouts retain the serving replicas while
one additional replica starts and passes its readiness probe.

Applications can opt into first-party analytics on their profile's PostgreSQL
binding. The TanStack Start hook records cookieless page views and typed product
events. Operator queries include traffic dimensions, funnel steps, external
conversion joins and consented MCP call counts. The operations UI provides the
dashboard over the same admitted snapshot.

An authorized analytics read can select traffic and funnel totals through
`readAnalyticsSummary`.

AWS platform destroy waits for a completed CNPG base backup and verifies
continuous archived WAL through a switch on the primary. The read-only
`applik8s postgres-backups --profile <p>` command selects a verified
generation and base backup. Recovery pins and rechecks that backup before
bootstrapping a fresh cluster.

An AWS platform profile can select the CloudWatch Observability EKS add-on
with `inCluster.cloudWatch`. Its Pod Identity publishes Container Insights.
Optional classified access logs reuse the Envoy Gateway composition and an
allowlisted log group retained across platform teardown.

A Local application no longer ends when its readiness cannot be observed for
a minute. Late probes on a busy host, or a missing readiness frontier, used to
exhaust a 60-second ceiling and tear the whole application down
(`LOCAL_APPLICATION_READINESS_OBSERVATION_CEILING_EXCEEDED`), which stopped a
long-lived development host after about an hour of shared-machine load. The
application now stays open and serving, reports `blocked` with that code, and
returns to `ready` on the next healthy sample. Proven failures still recover
as before, and unproven ones still never repair.

A TanStack Start development server can serve the UI in front of an
application that is already running. Set `APPLIK8S_DEV_APPLICATION_ORIGIN`
(or `applik8sStart({ developmentApplicationOrigin })`) to the running
application's loopback origin: `vite` then forwards every Applik8s request,
including SSR reads, to it and keeps HMR for components, so a UI edit needs no
application rebuild and the application's data stays loaded. Only a loopback
`http` origin is accepted; builds ignore the setting. That server's discovery
keeps the selected profile and installation but needs no configuration value:
the running application already resolved them, so a value not supplied is
materialized as a type-valid placeholder (`configurationResolution: 'shape'`
on `discoverApplicationGraphWithExports`). A build still requires every value.

Shared EKS product plans can pass validated platform bindings to Agentic Start.
The profile reuses PostgreSQL analytics and search and projects product-scoped
NATS and Hatchet credential references. Kubernetes workloads use their own
PostgreSQL Secret where the access calculation supplies a workload role.
Product email plans reuse the SES Easy DKIM identity lowering and add a
configuration set, MAIL FROM records and filtered feedback delivery.
The authoring skill now starts with a capability lookup and package catalog.
Run `bun run applik8s-skills install` in a consumer repo to install the skill
from its pinned `@applik8s/dev` and add a discovery link to `AGENTS.md`. Run
the command again after upgrading the package.

EKS products can use the platform’s retained SES inbox to receive mail at
exact addresses on an explicitly owned zone. The product plan publishes
the MX record, joins the active receipt rule set, and keeps the raw mail
under an isolated prefix. A queue carries SES scan verdicts to the inbox
adapter. Notification requests can retain and deliver email thread headers.

Native model writes store JavaScript `null` as SQL NULL in every nullable
column, json and jsonb included, as drizzle does. `Model.insert` and
`target.update` used to bind `null` for a json column as the JSON value
`null`, so a `check (num_nonnulls(a, b) = 1)`, an `IS NULL` query or a
partial index saw a value where the application wrote none. A required json
column, which cannot hold SQL NULL, stores JSON null. Both forms read back as
`null`, and a native `findPage`/`find` filter `{ column: null }` on a json
column matches both, so rows written earlier still match. An omitted or
`undefined` property is left out: on insert the column takes its default, on
update the value is unchanged (an explicit `undefined` in an update patch
used to fail at the driver, or remove the property of a JSON-envelope model).
`clear()` keeps its meaning and is now the same as `null` for a nullable
native column. This replaces COMPAT-4's "`null` remains JSON root null".

Read snapshots no longer wait for writers. `context.snapshot` took the
change-commit advisory lock that every write transaction holds until commit,
so any read queued behind the longest write in progress, and still returned
the pre-wait view. Reads now take no lock; writers append change rows under
the commit-frontier row lock, so the snapshot sequence stays an exact resume
cursor. A deterministic database refusal from a command (unique, foreign-key,
check, not-null or exclusion violation, or permission denied) is recorded at
once as the typed terminal failure `database_refused`, naming the reason and
the constraint, table or column, instead of exhausting delivery attempts as
`processing_failed`; HTTP answers 409 (500 for `permission_denied`). A query
over its execution budget answers 503 `query_budget_exceeded` with the query,
operation and budget, and throws `ApplicationQueryBudgetExceededError`,
instead of 500 `internal_error`.

Search indexes keep up under steady writes. A shared-scope copy of a row
change (from a model's `invalidation.sharedWhen`) is now marked in the change
journal (`applik8s_model_changes.shared_copy`, added by the framework
migration) and no longer forces a full rebuild; only a true model-wide
invalidation or reset does. A rebuild catches up from its snapshot point and
takes a new snapshot only when a model-wide change lands after it, at most
`maximumSnapshotAttempts` times (default 4). The generated search worker
answers `/ready` with 200 and `phase: catching-up` or `rebuilding` while it
lags, and 503 only after a failed synchronize or rebuild. On Local, the
readiness observation ceiling now counts one process's own continuous
unreadiness, so late probes spread across processes under CPU contention no
longer end the application.

Local development uses Biomancy by default for eligible member updates. The
`@applik8s/biomancy` package adapts the standalone Biomancy core to the
member-slot seam. Local profiles select it for `memberReplacement` and
`memberUpdate` unless they name their own provider, and other deployment
targets keep process replacement. A declined update (a stale generation,
another compiler envelope or an unusable callback) still replaces the worker.
On a worker that cannot take the update channel, such as one under a Bun
host, the default falls back to process replacement and logs why; an explicit
profile choice is refused there instead. `localProcessMemberReplacement`
opts a Local profile out of in-place updates.

Local development with `--dev-tier query-body` handles edits to queries,
command handlers, workflow tasks and worker dependencies. The compiler builds
the workers that consume the changed source. Eligible callbacks use member
slots, and other workers use Local process reconciliation.
`updateObservation()` reports the artifact count or the rule that selected the
full checked refresh. [Local development](docs/local-development-iteration-sprint.md)

Processful capabilities now run on a `ProcessActorRuntime` host
(`@applik8s/runtime/process-actor-runtime`). A host binds one process to a
logical actor key and epoch: a newer epoch fences every older handle, a crash
shows as `lost` and recovers only under a new epoch, endpoints carry a
per-epoch credential that never serializes, and `exec` commands never receive
the process's secrets. `createLocalProcessActorRuntime` runs plain local
processes; it is not isolated, is for development only, and refuses an egress
allow list it cannot enforce. Providers prove themselves with
`processActorRuntimeConformance` from `/process-actor-runtime-conformance`.

The OpenCode adapter (`OpenCodeAgentProvider`, `OpenCodeHarnessProvider`) now
takes `{ host, actor }` instead of `port` and `spawn`, and runs `opencode serve`
on that host. When the server dies, the next request starts a new epoch, and a
harness run reports it with an `OPENCODE_SERVER_RECOVERED` event and
`recoveredEpochs` on its receipt. Model keys are passed as `secrets`. The
`applik8s dev --agent-port` option is gone; the host picks a loopback port.
`@applik8s/code-agent/testing` adds the `AgentHarness` conformance suite.

The `@applik8s/browser` preview composes an ordinary actor with a named
`ProcessActorRuntime` binding. `@applik8s/browser-process` provides a Moli-first
Local binding with Chromium fallback at startup. The Local provider uses scoped
CDP and a mandatory HTTP proxy for mapped fixtures. A lease names the service's
exact host and port grants and can narrow selection to the engines qualified
for the procedure. Live-source and
principal-bearing profiles require isolated provider qualification.

The browser preview can checkpoint an authorized origin into an encrypted
private object. The ordinary actor records and fences the checkpoint. The
key is opened through the selected secret source. Restoration is scoped to
the environment, actor, origin and exact engine build. A Local Chromium
fixture binding can persist cookies and local storage across browser restarts.

Applications can declare runtime secrets with `app.runtimeSecret(name, { value,
readers })`: values acquired while the application runs, such as a webhook
signing key. Workflow steps store and rotate them through the handle, which
never returns the value. Only the named readers' private provider runtimes
open them, inside `runtime.runtimeSecrets[name].use(...)`. Readers are named by
implementation, so per-profile runtimes of one implementation take a single
`readers` entry, and the installed one holds the keys. Each secret has its
own sealing key pair, so writers cannot decrypt what they store, and revoking
destroys the keys as well as the sealed generations. Revoke goes through the
custodian reader, and the receipt says the keys are destroyed only after it
confirms. This release supports Local; cluster key custody follows.

Local PostgreSQL now runs a versioned privileged setup on create, reopen and
update (`@applik8s/operations/postgres-privileged-setup`). It creates the
NOLOGIN `applik8s_owner` role and the objects that must not belong to the
runtime role, records the applied version, and applies only newer steps. Application tests
can use the in-memory vault in `@applik8s/operations/runtime-secret-conformance`.

A workflow or task body that calls an imported helper after a `for (const
item of items)` loop now bundles that helper into the generated worker. Before,
the dependency analysis read the loop and the statements after it as one
declaration. It treated the helper as a local name, and the worker failed with
`ReferenceError: <helper> is not defined`.

Inside an open model edit, a model command now joins that edit's transaction
wherever it is called from, including helpers in other modules. Before, a
command called from a helper inside a workflow step or HTTP handler could go
out as a separate durable command. It then could not see the edit's
uncommitted writes and could wait on the edit's own locks until the step timed
out. Such a call now behaves exactly as if it were written in the edit
callback. Operations that are not model commands still use the host runtime.

A retried attempt of a workflow step, actor turn or agent run now adopts the
durable command its earlier attempt admitted, and gets that command's recorded
result. Before, the new attempt's deadline and attempt number made its
authorization look different, and the retry failed with
`applik8s-command-admission-conflict`.

A typed HTTP route is published by exporting its operation from the
application entrypoint. A server-only route now says so with `internal: true`
in its contract. A declared route that is neither fails compilation with
`APPLICATION_HTTP_ROUTE_NOT_EXPORTED`, naming the operation, instead of being
silently unreachable. Exporting an `internal: true` route fails with
`APPLICATION_HTTP_ROUTE_INTERNAL_EXPORTED`.

A webhook's `authenticate` callback now receives the route's selected provider
bindings, the same as its handler, so it can verify a signature through a
selected private runtime that holds the signing secret.

Webhook routes can declare `responseHeaders` (lowercase, unreserved, up to 8).
The handler sets them with `context.response.setHeader(name, value)`, typed to
the declared names, and they are sent on the successful response. Framework,
transport, caching, cookie and cross-origin headers are reserved.

Applications can throw `ApplicationRequestError(status, code)` for a declared
client error. Query snapshots, commands and generated HTTP routes answer it with
that 4xx status and `{ "error": code }`, and the HTTP worker carries it across
its internal query hop. The message is never sent. Any other thrown value,
including an ordinary error with the same fields, stays HTTP 500. Statuses 401,
403 and 407 stay with the framework.

Experimental Rivet event log: `APPLIK8S_EVENT_TRANSPORT=rivet` selects a
caller-supplied `@applik8s/runtime-rivet` adapter through
`createApplicationEventLogPublisherFromEnvironmentWithAdapters`. The default
loader still omits it. Event delivery attempts can now report the `rivet`
transport. A provider-neutral EventLog conformance suite in the testing
package runs against both JetStream and Rivet.

Local reopen compares retained Docker driver options by key and value, so
JetStream and S3 fixed backings can reopen when Docker returns the same options
in a different order.

Eligible Local query callbacks have separate module entries in the gateway's
Build publication. The worker keeps a request-scoped handler snapshot. A Local
development profile can select both a member slot provider and a stack-side
member update resource (`memberUpdate`). A body edit to one callback in one
running worker is then delivered in place over the worker's inherited pipe, in
the same Alchemy apply and scope, while `ApplicationProcess` keeps its launch
checks; anything else replaces the process. `@applik8s/runtime/member-slot-conformance`
exports the provider conformance suite.

Local query edits now select the ordinary full update before warm dispatch
when the changed gateway requires generation-owned private inputs. The compiler
joins the warm writer and retains the serving generation through the update.
Ordinary admission still verifies private inputs. Unexpected proof failures
continue to propagate.

Local startup observation includes aggregate counts of selected declarations and
process attempts during initial apply. The controller keeps the final sample
through close. The counts record startup transitions and carry no process
identities.

Warm gateway preparation (Source candidate): index callback dependency bindings once instead of rescanning the complete module for every newly reached declaration. Preserve the same transitive closure, original declaration order, duplicate bindings and import selection. Fixed request-only preparation marks now distinguish identity/contracts, callback generation, query writers, gateway source and resource generation; their transport remains awaited and joined. Thirty focused controls and eight selected semantic roots pass. A neutral 10k-declaration generator sample improved from 1589 to 141 ms; this is not an attribution of an application timeout or a serving result. No cache, authority/currentness shortcut or deadline change is introduced.

Warm compiler retirement causes (Source candidate): keep the original local cleanup exception, and preserve both operation and retirement failures when they occur together. A simultaneous operation/runtime-footprint close failure now uses the existing closed `close-incomplete` classification; a lone footprint close failure keeps its original identity. Join/custody behavior, public/IPC data shape, deadlines, resource limits and authority are unchanged. Five inert fault controls and four selected semantic roots pass; this does not establish the cause of an application request timeout or qualify an installed artifact.

Warm request emission checkpoints (Source candidate): the existing correlated request step channel now retains the furthest entered planning, gateway preparation, bundling or artifact-capture boundary. Four bounded awaited emission writes and four post-emission composition/source-observation/writer-join/stage-preparation marks carry fixed labels only; parallel work may overlap, so these are not active-stack, completion or exclusive-cost claims. Original exceptions/cleanup and the 60-second request deadline remain unchanged. Actual application timeout diagnosis and repair remain open.

Inline query/view database capture: preserve the original callback and bind its exact declared database through the existing managed runtime instead of retaining an included authoring profile module. Exact-object selection and independent helper scopes are required; authority/currentness/closure limits and deadlines remain unchanged. Callback serialization exceptions retain their original cause for diagnosis. See [the internal contract](docs/query-database-capture.md). Application recovery/performance is separately verified.

Isolated discovery configuration Source: snapshot plain own nonsecret string data before Worker cloning and reuse it for parent reproof. Accessors/proxies/custom prototypes cannot be laundered into accepted data by message cloning; hidden fields are omitted without access. No identity/grant authority, runtime budget or provider guard changes. Current delivered family remains separately identified; Source follow-up qualification is not consumer adoption.

Profile-scoped role bootstrap Source: `role.bootstrapFromProfile` declares required nonsecret identity references outside the shared authority manifest. The genuine matching assembly profile resolves them into the existing one-time eligibility tuple after exact owner/plan/provider/configuration proof; other profiles emit no candidate tuple. Active grants, provider verification and runtime admission/replay/revocation guards are unchanged. See [the contract](docs/profile-scoped-role-bootstrap.md). Installed worker and real application adoption remain separately qualified.

Local query output compatibility (Source correction): select the maintained standalone emitter before SDK compilation while preserving retained incremental contexts and affected-only publication. Wide lazy graphs exceed the bounded automatic shared-output format; its 64-output/30-module checks remain unchanged. A standard SDK dynamic-import lowering experiment produced 88 outputs versus 86 and is retained as a failed repair hypothesis, not enabled in production. Explicit immutable bundle-reference compilation and bounded OCI sharing remain available; automatic general Local factoring and actual consumer recovery/performance remain open.

Opaque provider construction contracts (Source correction): installation materialization preserves the complete versioned private-runtime definition instead of interpreting JavaScript template-like text as installation expressions. Ordinary surrounding installation data still resolves normally; exact selected-plan correspondence, graph provenance, copied-graph refusal and workload-only hydration remain unchanged. A neutral real-public-authoring case reproduced the original present/present contract mismatch before this correction; final focused checks and original consumer adoption remain pending.

Shared container layer ordering (Source candidate): copy the exact selected shared modules before each component entry, giving sibling Dockerfiles with the same dependency table an identical build prefix. Standalone, retained and migration layouts remain byte-identical when no shared table is present; file/currentness guards and component image identity remain. The existing real-file sibling emitter regression now checks prefix reuse eligibility. Actual Docker cache/layer reuse, artifact adoption and storage/performance gains are unmeasured; this does not diagnose the pending application emission failure.

## Unreleased — original shared-cohort fan-out

Shared-cohort partial correction: a query with generated copies spanning different cold cohorts now re-enters each original retained context separately, rather than regrouping unrelated cohorts. Complete original options and all closure guards remain. The full producer regression found this defect; real SDK fan-out and published-sibling checks are authored for the successor and remain unrun.

## Unreleased — shared reactive lazy-entry closure

Correct the maintained two-entry shared-output selector for genuine esbuild lazy-entry modules. Both the source and emitted graph must contain the corresponding dynamic import; the complete original producer batch prevents another component from entering that closure. Output/input/currentness, original sibling, publication and owner limits remain unchanged. Related regression coverage includes the actual SDK/Local emitter, lazy-file retention across edits/eviction and canonical-alias sibling refusal. This successor has not yet completed its functional/type qualification or consumer adoption. It does not claim globally automatic compile-once factoring or a measured speedup.

Warm request timeout diagnostics — Source candidate: expose a passive nominal reader for the actual parent request deadline. It records the fixed await frontier and configured/effective/elapsed milliseconds, preserves the same thrown Error through existing normalization, and changes no deadline, Source/currentness, child retirement or authority rule. It neither classifies an old failure retrospectively nor proves a child cause or performance result. Seven focused neutral controls and five selected semantic roots pass. These are Source-only checks, with no child compiler, new artifact, application rerun or performance result.

Local warm compiler context retention (Source candidate): retain up to four live SDK contexts under the unchanged eight-context owned-engine ceiling, while keeping the existing 64 option identities, build and age bounds. Join least-recently-used idle contexts before replacement; keep published bytes/pins intact, recreate cold contexts from freshly checked options, and latch uncertain retirement. Eighteen focused inert controls pass, including pressure, joined retirement, option signatures and the real negative protocol round trip; 332 unrelated cases were skipped. Three selected semantic roots pass after preserving and correcting two initial TS18048 errors. These are Source/component checks, with no genuine owned API, application Ready or performance result.

Genuine shared-output SDK regression — authored UNRUN: add a maintained character test against the original reactive emitter and real workspace SDK, with no generated-service evaluation. It checks a bounded query pair, actual shared-file membership, complete file/image identity and exclusive awaited result persistence; neutral outputs are retained, and normal SDK stop is not joined custody. One selected semantic root and one-file lint pass (zero errors/warnings, two infos); the earlier lint-failed attempt is retained. No SDK test body, image, application, speedup or native/warm adoption has run. Original current consumer repair remains independent; see docs/shared-node-bundles.md.

Bounded OCI source coverage follow-through: separately exercise the actual cold stream-processor shared pair and the single-gateway standalone branch. Both new controls pass with inert SDK output (351 skipped), changed test semantics pass, and one-file lint has zero errors, one style warning and 32 infos. Original production bytes and earlier six-control result are unchanged; no final aggregate eight-case, actual SDK/image/provider/native/consumer or speedup proof is claimed.

Bounded cold OCI sharing — Source candidate/scoped controls: existing query/stream producer requests shared ESM chunks only for unpacked Kubernetes/AWS pairs within its unchanged two-entry build limit. Keep the original build facade/plugins/graph binding/writer joins, full module image identity and strict file table; single-entry/native/retained outputs stay standalone. Six actual producer controls with inert SDK output pass (345 skipped), two selected semantic roots pass and two-path lint reports zero errors, 29 warnings and 33 infos (22 display-suppressed). Genuine SDK splitting/Docker/consumer/performance remain unrun; global stable factors, cross-generation pins and native/warm adoption remain open. This Source change does not enter the independent consumer repair family. See docs/shared-node-bundles.md.

Shared container inventory — scoped Source milestone: the existing Kubernetes/AWS inventory reader binds nested v2 entry and Dockerfile metadata to the actual paths and rechecks all selected bytes using the original strict reader. Both Local and AWS-local v2 paths explicitly remain closed before native preflight. Four new neutral filesystem cases plus one legacy positive pass (27 skipped); two selected semantic roots pass, and two-path lint has zero errors, one warning and three infos. No new selector, authority, SDK/native/image/provider/application execution or performance qualification. Automatic factor selection, complete native/warm reference lifetime and genuine consumer adoption remain open. See docs/shared-node-bundles.md.

Shared carrier correctness — scoped Source successor: keep the public entry-file digest distinct from complete module/image identity; freeze every observed file row before issuing a closure; preserve the exact module failure kind through the existing Result/child diagnostic corridor. A real reactive finisher with inert outputs verifies dependency-only image identity sensitivity, while ordinary and genuine borrowed-pin mutation controls prevent expected-table rebaselining. Original review and failed test-typing history remain; corrected focused assertions and selected semantics pass in separate bounded campaigns, not an aggregate final suite or normal build. Automatic factors, native/warm v2 lifetime ownership, actual consumer adoption and performance remain open. See docs/shared-node-bundles.md.

Shared reactive output closure — scoped Source milestone: retain reachable ESM modules once under the existing output root, include their complete selected bytes/modes/relative paths in component identity, and carry an exact bounded v2 execution-files/container layout. A borrowed original shared-bundle pin covers transitive references and invalidates on release; immutable publisher objects never receive container metadata. Fourteen unchanged codec controls and five final carrier controls pass in separate campaigns, twelve selected semantic roots pass, and two real emitter/owner controls pass with inert bundling (343 skipped). Selected lint has zero errors, 29 warnings and 35 infos. Prior failed attempts remain failed. Default splitting is still false; automatic factoring/export choice, v2 warm publication/custody, actual Docker/installed/native/consumer adoption and performance gains remain open. No source or runtime authority is granted by an execution-files DTO. See docs/shared-node-bundles.md.

Callback metadata contract clarification — scoped CPU qualification: the added actual Node-owner characterization passes separately with 11 unchanged cases deliberately skipped, followed by zero errors in both selected semantic roots. Proxy containers, both arrays and revocation trigger no trap callbacks or Source-file getter reads; the existing revoked-array native TypeError remains a closed refusal. Production behavior is unchanged from the accepted callback-metadata candidate. This optional contract/control follow-up is not a new consumer prerequisite or a portable Proxy-detector promise. Normal build, artifact and actual consumer readiness remain separate.

Callback metadata reflection contract (Source clarification): portable deployment lowering validates ordinary serialized DTO shape/content under the existing canonical JSON semantics; it is not a hostile-JavaScript Proxy membrane. Node Source reproof retains its native Proxy refusal separately. New causal Source-owner controls for Proxy containers, both arrays and revocation are authored UNRUN; no trap-free portable guarantee, hidden Node lookup, broker/API, authority relaxation or consumer result is claimed. Existing revoked-array TypeError is a closed refusal, with no new normalized-outcome promise.

Identity callback dependency metadata — scoped Source qualification: the corrected real serializer/resolver and nominal-origin suite passes 11 controls. A subsequent exact-optional test-DATA typing correction passes its one changed legacy case with 10 deliberately skipped unchanged cases; both selected semantic roots then pass with zero errors. The original four-pass/six-fail fixture assumption and later one-type-error run remain failed historical evidence. Production validation is unchanged across the two test corrections. These bounded existing-input CPU/static checks use normal operator tooling; no normal build, artifact, installed consumer, callback/provider execution, application Ready or serving result is qualified.

Identity callback dependency metadata (Source candidate): deployment lowering accepts the existing captured preparation key and ordered binding/provider resolver inputs alongside source, analysis source and resolve directory. It validates own enumerable DATA fields and dense unique nonempty string arrays, retains optional legacy shapes and hashes the complete callback content. A preparation key or recomputed content stamp grants no origin or binding authority: selected graph correspondence and the compiler's independent Source reproof remain required. The existing nominal-wrapper regression and new metadata/digest/accessor/malformed/legacy controls are authored UNRUN; artifact adoption, application Ready and serving qualification remain open.

Warm query baseline private evidence — scoped qualification: 28 focused controls pass (10 inherited required-cold file-policy, 9 private message/accessor/bounds/I-O cases, 2 actual producer catch/close with inert bundling and 7 parent-locator/public-reader cases); 343 unrelated monolith tests are deliberately skipped. Ten selected semantic roots pass with zero errors. No real application Error/configuration, helper, Worker or provider runs. The correction makes a future issued baseline failure inspectable owner-locally; it does not identify or repair the underlying retained application cause or supply Ready/performance qualification.

Warm query baseline private failure evidence (Source candidate): the original producer baseline catch retains at most 1024 UTF-16 code units of an own native Error message DATA value in the same original private generation, before its existing wrapper/closed IPC projection discards it. This prefix may contain sensitive values: exclusive0600 private evidence only, never stdout/stderr/public observation/ordinary Error JSON or an exported artifact. Stack, arbitrary causes, getters, Error graphs and configuration files are not inspected. Existing private-file checks/bounds/failed-byte preservation are shared with the unchanged required-cold operand policy; parent-owned nonenumerable generation metadata locates evidence without granting a read or proving it exists. Optional diagnostic failure cannot cure or replace the original refusal. This repairs demonstrated information loss, not the underlying application emission failure. Focused neutral filesystem/I-O/producer/locator controls and selected semantics are authored UNRUN; no application retry, new runtime selection or Ready/SLI result is claimed.

Shared Node bundle references — scoped qualification: six real compiler/file/module controls pass, including a component-only edit with one compiler input, stable dependency/sibling files, persisted/transitive reopen, version/tamper/refusal/CommonJS cases and same-physical unused-alias add/retarget/remove identity controls. Three selected semantic roots pass with zero errors; the supported compiler-only normal build passes. Manifests now store unique actual physical reference/digest edges. The original six-pass/16-type-error campaign is retained, not relabeled. This is an opt-in build API, with no automatic emitter/native/container/watcher adoption or measured application speedup.

Shared Node bundle references (source candidate): opt-in compiler build/link API reuses the existing immutable publisher, compiles explicit ESM dependencies once, links component modules by reference, persists/reopens their dependency graph and pins all referenced bytes. Default application/native/container paths are unchanged. Focused real-build/module controls authored UNRUN; no native application, performance, restart or consumer qualification is claimed.

Warm Local private configuration and baseline diagnostics — scoped qualification: the source handoff and closed failure projection are independently accepted. Three real-emitter controls with inert bundling pass; fifteen other passing focused assertions are reused from a separately failed mixed campaign. Twenty-one selected semantic roots and the supported compiler-only normal build pass. This is source/component evidence, not whole-workspace CI, application Ready, a unique prior failure cause or save-to-response qualification. Earlier authored-UNRUN entries below preserve their commit-time status.

Warm Local private configuration handoff (Source candidate): forward the same validated metadata already retained by warm boot into reactive emission, matching the existing cold route. Hydration alone is not emitter coverage. Missing/wrong-runtime proofs still refuse, Kubernetes/direct routes are unchanged, and no new public input or authority is introduced. Neutral real-emitter/inert-bundler controls are authored UNRUN. The retained application failure cause remains unproved.

Warm query baseline failure diagnostics (Source candidate): retain the original failure as a nonenumerable child-local cause while preserving the existing sanitized transport. Capture only exact reactive-owner checks or the actual scoped emission boundary before cleanup, and round-trip those fixed negative labels through the existing refusal/public reader. Unknown or copied Errors remain unclassified. This repairs the demonstrated loss of actionable baseline failure detail; it does not establish the cause of the retained application failure, enlarge any cap/budget, enable a runtime path or qualify a new artifact/consumer. Focused inert regressions and selected semantics are authored UNRUN.

Compiler connection consistency (related Source candidate): agent state and workflow invocation-authority resolution refuse contradictory physical cluster/database metadata before choosing a shared connection; workflow selection also rejects conflicting selected graph database providers. Logical authority namespace and table differences remain compatible. Focused descendant controls are authored UNRUN; there is no build, artifact replacement, provider/SQL/runtime or consumer result from this source change.

Compiler connection-environment consistency (Source): contradictory physical cluster or database names under one environment variable now refuse before authority dependency lowering instead of selecting a model by graph order. Same-connection model tables and distinct logical authority namespaces retain their existing behavior. Three focused graph-DATA controls pass; no emitted/runtime/consumer qualification or change to the already delivered artifact family is claimed.

Native authority lock-scope entry (unqualified implementation Source): capture an internal optional binding to the existing canonical scoped facade before native command/root/Model.edit/terminal work. Generated same-provider HTTP/agent edits and exact-connection processors acquire catalog→authority before business locks while retaining actual final receipt revalidation, protected clock and original SQL settlement. All lookup/nested/related metadata copies forward the original captured scope without evaluating a later accessor; nested capture precedes parent driver awaits. The original named revalidator lookup/receiver/order remains separate from rest copying. A callback shape supplies no authority; legacy/foreign-store/other-writer compatibility and public native admission remain open. Neutral lifetime, selected-binding, embedded-SQL rollback and emitter controls are authored UNRUN; no semantic type/runtime/consumer result is claimed. See docs/public-native-transaction-frontiers.md.

Native Local Hatchet port declarations (Source candidate): selected `WorkflowEngine.hatchet` bindings can snapshot a complete physical host-port tuple; omission preserves legacy allocation. Existing exact retained selection and late host/Docker freshness guards stay mandatory. Selected sibling overlaps refuse; source-issued passive refusals retain closed role/port DATA without container output or adoption rights. Focused neutral refusal/identity/contributor controls and genuine compiler issuance/materialization pass; actual syntax/semantic checks pass for 15 selected roots. No provider startup or consumer result is claimed. See docs/local-application-lifetime-map.md.

Private native two-scope DATA predicate (unselected Source): evaluate BOTH the closed explicit permission and operation scopes over bounded input/target/model/identity JSON. Missing, nonscalar and differently typed facts remain unresolved through ne/not; no coercion, inherited fields, callbacks or authority dimensions are supplied. This pure predicate has no production caller or public export and cannot prove policy currentness or actual fact provenance. Genuine selected native ownership, scope-to-command binding, dispatch/concurrency/terminal/result/commit and original consumer qualification remain open. New controls are authored UNRUN.

Private committed-request capacity (unqualified Source): the existing policy writer initializes stable application/operation history only in a proved fresh authority namespace. Every canonical new original charges both current sliding-window counters using SQL time in the same transaction as the original and business work; a second-row failure or failed commit rolls back the whole prefix. Policy/catalog/window changes do not reset history. Missing retained counters require explicit migration, and exhausted storage refuses. This is committed-request accounting, not complete failed-attempt, ingress, concurrency, cancellation or terminal-result protection. One provisional repository frame admits only one new original; that is not cross-repository concurrency proof. Existing native/public guards remain closed. Related controlled SQL and inert regressions are authored UNRUN; two helper lint fixes have separately recorded narrow static evidence, not runtime qualification. See docs/public-native-provisional-transaction-composition.md.

Authority receipt revalidation now uses the existing exact owning-transaction facade check. A mismatched nested handle refuses before revalidation SQL; ordinary same-handle and outside-owner behavior remain. The controlled regression declares a genuine pre-commit boundary and tests revocation plus rollback restoration. This Source candidate does not qualify live SQL/native/customer execution or enable a new route.

Explicit native-child public-purpose policy (unqualified Source): typed `postPublic` can select actual existing `application.permission(...)` bindings through `nativePermissions`. The same registrar/replay carries bounded declaration IDs; compiler projection requires their exact actual manifest definitions and captured command closure, binding child versions, operation/permission scopes and manifest revision into the existing policy. Canonical publication/read reprove current application-owned permission rows under the original locks; absent, retired, changed or foreign permissions refuse. A copied binding, dependency or public classification supplies no child purpose. This first subset excludes raw native edits, scoped/private models, additional read/effect families and cross-database graphs. Carrier construction now requires explicit current child policy but remains DATA, not dispatch or scope-evaluation permission. Existing native guards/public emission remain closed. New controls are authored UNRUN; quotas, terminal/result handling, real assembler, runtime and artifact/consumer qualification remain open. Earlier private checkpoint entries below retain their historical scope.

Private atomic policy-set publication (unselected Source): extend the existing canonical writer with exact captured single/set modes, bounded full-member hashes, application-budget coherence before/after writes, per-member previous-content CAS and one outer commit/revision. A stale member rolls back the full set; single updates cannot split the global budget. Untargeted/historical policies and originals remain, with no omission-as-revocation or automatic collection. No genuine producer/factory/public HTTP/native quota permission is selected. See docs/public-invocation-policy-publication.md.

Private public-invocation policy contract (unselected Source): bind all explicit operation/application request, window, concurrency and original-retention/result limits plus fixed transport/credential/result/effect semantics in canonical policy content, actual reader projection and whole-frame reproof. Missing/legacy limits refuse; same-revision changes retire the frame. No atomic quota/result enforcement, public factory/route, genuine compiler/configuration binding or native permission is selected. Prior exact f86 compiler artifact and consumer continuation stay frozen. See docs/public-invocation-policy-publication.md.

Query compiler checkpoint diagnostics (Source): startup can retain a closed source-closure-witness-* miss from the existing witness owner instead of losing it at the generic witness phase. The same bounded phase enum drives child encoding, parent decoding and public projection. Unknown/legacy misses retain the generic label; no Error message/stack/path/config payload is read. This changes diagnostics only, with no guard, timeout, cache, admission or native lifecycle relaxation.

Private public-invocation policy publication (Source): add an unselected canonical PostgreSQL writer for exact bound policy content/current catalog, idempotent publication, explicit previous-content CAS and atomic authority revision changes, including disable. Reader/writer share the closed decoder and existing canonical revision SQL. Original invocation rows and all principal/native denials remain. No root export, producer/factory/route or runtime authority is enabled; focused controlled-SQL qualification and eventual genuine compiled deployment integration remain distinct.

Unselected private public-invocation PostgreSQL backing now reads explicit canonical v2 policy and current authority revision under the existing catalog/authority locks, and preserves stable originals using insert-only authority records. It requires its own outer transaction and joins accepted driver work before callback settlement; caught driver failures cannot become a commit. No schema migration, policy writer, public API/caller, native effect, replay/result or live SQL qualification is supplied. Accepted logical operations include post-query validation; rejected detached writes force rollback rather than committing under a successful driver result.

Private public-invocation owner lifecycle: accepted work is registered before repository code can reenter close. Close joins actual transaction settlement and preserves synchronous repository failures; closing before dispatch prevents new repository work. This remains unselected Source groundwork, not a live canonical or native transaction capability.

Versioned public-invocation DATA and private owner groundwork: fixed closed JSON codecs are distinct from v1 identity admission and from genuine issuance. Scoped handles cannot be copied, borrowed across owners or used after their transaction; canonical repository/native composition remains unselected and unqualified. Existing native command, function-native transaction/edit and failure-record paths fail closed on the new reserved carrier rather than ignoring it. No callable anonymous mutation route or admission support is added.

Private public-browser transport source groundwork: exact host-origin policy and strict request-method, Fetch Metadata, JSON and fixed-header checks are available only as an unselected compiler building block. Existing HTTP workers retain byte-identical optional Origin metadata normalization. No route opts in, identity is not bypassed, and no anonymous mutation API or admission is implemented.

Captured native rewrite Source: both host emission and validation retain the original captured Buffer so the existing guarded syntax cache can avoid their repeated parses. Fresh decoded-content hashing and import/anchor validation remain; strings and unknown/changed Buffer identities reparse. No native execution, artifact adoption or real serving improvement is qualified here.

Private compiler byte-cache Source: bind each asynchronous operation to its original identity, witness and output-byte snapshot. Keep full file revalidation, replay and output digests/bounds; incomplete closure remains cold-only. Concrete persistent-driver and runtime/consumer qualification remain separate.

Original compiler-owner cancellation (Source): Local close with runtime-output reuse starts the existing writer-only cancellation before joining pending admission. The same owner signal now reaches private single/batch preflight queues, response/rotation joins and cache/query validation. Cancelled or late work cannot return a successful result; original failures and uncertain own-group retirement remain retained. Integrity-only cache validation preserves the exact Source-issued owner cancellation rather than relabeling it as an invalid entrypoint; copied error codes/messages remain ordinary failures. Full pin/storage release still follows the original application/writer joins. No new public operation, serialized signal, budget, signal target or cleanup permission. Source controls and real-child/adopted behavior remain unexecuted/unqualified.

Workflow prepared-output publication (Source): carry actual write:false SDK output bytes through the production prepared-build operation, bind SDK relative metadata to its captured working directory and snapshot original byte vectors before later awaits. The private prepare/commit bridge uses those bytes and actual guarded parser observations with the existing baseline codec/store/publisher; output publication/full-byte pin reproof return the publisher's real opaque reference. Every baseline remains closed:false. Outer discovery/authority/currentness and a concrete persistent driver remain unselected and unproved; no Native or performance gain is claimed.

Workflow generated-input preparation (Source): record the exact UTF-8 strings handed to existing generator writes, returning private intended-byte records only after successful write/close. Bind relative write coordinates at call entry; do not reread paths or treat intent as parser consumption. Witnessed builds compare actual consumed generated-file frames with those captured records; unused generated files need not parse. Existing provider/callback writers now use the existing settled-emission join so one failure cannot leave a sibling write running behind a returned failure. This deliberately waits for all siblings and uses declared failure order, retaining falsy/original causes; the records grant no durable write, filesystem, unit, admission or cleanup authority.

Compiler consumed workflow inputs (Source): the ordinary workflow emitter now calls one maintained prepared-batch operation for its original standalone build and actual per-target SDK metafiles. Original target IDs/names/paths and graph identity are bound before preparation awaits; all scoped metadata joins before finalization. An existing explicit witness scope additionally selects the reviewed guarded byte producer and returns its actual joined snapshot, with original plugin priority and cold/unclosed behavior for unknown loads. Compatibility imports reuse the same loader/frame implementation. No concrete persistent driver, affected-only target skipping, complete non-file/unit closure, CLI wiring or Native/consumer/performance qualification.

Compiler consumed probe currentness (Source): retain the original exists/access/Stat decision rather than silently recording a later filesystem state. A detected appearance/disappearance disables eligibility while the original result/error is preserved; a successful Stat supplies its actual consumed kind without a second read. Existing caps and independent fresh verification remain. No permission or absence authority is inferred.

The optional build-cleanup observation now preserves the supplier's literal Docker container name, including its leading slash, through a field-specific node-name comparison. Other identifiers remain unchanged. Complete and partially observed tuples retain their actual names; inconsistent supplied pairs or timestamps rejected by the supplier remain unavailable. This corrects c994's observation loss; it grants no native lifecycle or retirement authority.

Canonical discovery working directory (Source): explicitly bind absWorkingDir and nodePaths to one captured current directory, replacing esbuild's implicit module-import-time directory fallback for this path. Configuration fingerprints retain that explicit option. This deliberately defines drift behavior; real native resolver and consumer equivalence remain unqualified, and no profile/provider/admission boundary changes.

Compiler final-options witnesses (Source): capture bounded fingerprints of actual canonical builder options and original ordered plugins, including existing write/metafile overrides and start/end mutation fences. Unknown values are not traversed; getters/proxies/toJSON, substitutions and oversized data disable eligibility without changing build results. No environment/graph/plugin-body serialization or complete native package/configuration/toolchain closure, target reuse, outer CLI or consumer qualification.

Compiler native-file dependency witnesses (Source): record bounded actual JS/TS/JSON bytes before native loading and fence identities across the build, preserving the native loader/error result. Unknown/private-looking inputs, changed files, overlapping starts and byte/count bounds disable eligibility. Original descriptor hashing, session bounds and external owning deadlines remain; no complete package-configuration/plugin/external closure or target-reuse/CLI/serving qualification.

Compiler target-dependency capture (Source): witnessed canonical discovery records final native resolver fallthrough tuples through the existing resolver, with bounded metadata, transparent result/error return, fixed recursion markers and no inspection of unknown plugin data. Unwitnessed discovery is unchanged. This adds actual producer observation, not complete native file/config/plugin/external closure, persistent target reuse, CLI selection or runtime qualification.

Persistent output readback compatibility: scope the UUID to publisher-issued placements while preserving the existing read-only borrowed placement/pin contract. Borrowed pins remain outside publisher nominal issuance; no generated reference, writer ownership or join transfer is introduced. Connected toolchain-caller type checking is required in the source regression evidence.

Private compiler output persistence (Source): immutable published placements can be reopened by their root-scoped opaque UUID after a publisher lifetime ends. Bounded canonical pointer metadata and all selected output bytes are rechecked before issuing a fresh placement; prior pins and copied objects do not transfer authority. Existing quotas, exclusive ownership, retained last-good bytes and pin/close checks remain. This supplies output readback for the outer build adapter; fresh dependency discovery, baseline/target integration, CLI selection and consumer performance qualification remain open.

OCI artifact outputs may retain an optional bounded build-cleanup observation from the normal TypeKro helper. Older results leave it absent; malformed or unknown supplied metadata is explicitly unavailable. Builder identity and cleanup-command outcomes are copied without accessors, proxies, raw diagnostics or configuration, and deeply frozen. A command outcome grants no physical deletion, reclaim, lease, retirement or legacy adoption authority. Existing image/publication mapping and the original build-error path are preserved. Compatible supplier artifact and original consumer qualification remain separate.

Original-owner keep readback (Source F2 successor): serialize the full awaited read/publication with the existing update/recovery/restart queue and match the entry Ready revision. Claim currentness alone is not a generation fence. Preserve original lease, issued metadata and joined close; connected final-await updating/new-Ready/unchanged-Ready/authority-loss controls are source-added, not yet executed.

Native graph keep-set owner wiring (Source successor): capture preservation metadata after completed native Alchemy apply with the original lease and actual StateService keys; forward readback only through the existing private lifetime callback. Metadata unavailability cannot become a new Ready gate, final authority remains, and close joins capture. Qualify actual owner/generation/revision/close controls and compatible producer adoption; no public admission fields or cleanup permission.

Alchemy keep-set producer compatibility (Source successor): accept the pinned supplier's normal kind-omitted resource records across both state writers, inspectors and successful history, with strict resource/action discrimination and real producer-shaped controls. Preserve original e905 review/freeze and its 17 manufactured-kind test applicability limit; no installed or cleanup qualification is inferred.

Artifact preservation (Source successor): the existing Alchemy state store records successful artifact output versions and exposes a private typed read-only keep-set for explicit resource keys. Currentness binds the issued original state snapshot; opaque build refs, local container contexts and immutable images remain distinct. Unknown coverage stays held and no deletion or provider effect is added. Normal artifact/consumer adoption remains separate.

Installed checkpoint Source successor: statically select actual application-reached published dependency instances alongside fixed compiler entries, with no application evaluation or editable-body seal. Keep exact layout/content/currentness/reference checks, protected-input denial and finite bounds. Physical closure/admission and performance remain unqualified.

Typed HTTP raw-body reading now returns empty bytes for an absent body,
snapshots producer-owned bytes while enforcing the existing byte ceiling, and
releases its reader and attempts cancellation on failure or request abort. A
single active read callback avoids retaining an abort-promise reaction per chunk. Exact binary webhook
bytes remain unparsed until authentication; ordinary JSON, identity and
authorization policies are unchanged. Source controls and real application
qualification are separate.

Selected private-provider construction exposes an optional immutable
`runtime.assemblyProfile` (application, name, digest, implementation ID) from the
existing current selected implementation-plan grant. Legacy installation
selection leaves it absent. Identity compositions can check their actual
assembly profile at construction while preserving the separate Ory adapter
profile. This adds no principal, role, credential or admission authority;
compatible artifacts and original consumer qualification remain separate.

Internal outer-build Source foundation: a separate standard Alchemy Applik8s.Build resource prepares fresh discovery and plans transitive affected targets while retaining last-good state. Neutral provider/planner controls only; no public export, CLI selection, persistent compiler adapter or measured performance claim.

Required-cold unit refusal (Source successor): stop before evaluating an already-unqualified supplier module and retain its bounded URL/role only in an exclusive0600 file under the original private generation. The ordinary observer remains passive; public snapshots/errors carry no operand. Capture failure cannot authorize continuation or hide the refusal. This is first-failure diagnosis, not a module-qualification or warm-performance repair.

Warm body preparation (Source successor): reuse the captured callback's ordered injected-binding/provider resolver context through the existing strict DATA decoder. Unchanged helper materialization can remain a candidate; missing/malformed context, new captures and lexical scope changes still require a checkpoint. No handle/provider authority, compiler-unit repair, installed adoption or serving timing is inferred.

Gateway transport reader (Source preview): the existing bounded byte/UTF-8 reader is shared through runtime/http-body by application, agent and Kubernetes gateways. Agent/Kubernetes paths no longer buffer the whole body before their cap; raw agent JSON forwarding and owning error/admission contracts remain. This adds a focused preview subpath, not runtime/profile/credential authority. Neutral functional, inventory/type and installed adoption evidence remain distinct.

Private Job controller (Source successor): body limits now apply during streaming through the shared JSON reader, before admission or Job operations. Authentication, existing413/400 diagnostics and transport deadlines are preserved; ambiguous JSON and invalid UTF-8 refuse. Focused in-memory evidence does not qualify generated or installed runtime adoption.

Signal HTTP body limits (Source successor): action requests now reuse bounded streaming JSON admission, rejecting overflow before whole-body buffering and rejecting ambiguous JSON/invalid UTF-8 before action authority. Existing413/400 response shapes and current read/action authorization remain; transport deadlines are unchanged. Neutral stream qualification is separate from deployed gateway behavior.

Managed payments (Source successor): missing or blank provider-kind bindings now refuse before provider creation or cache reuse instead of silently selecting simulated payments. Explicit local/Stripe behavior, effect admission, origin/endpoint configuration and credential handling are unchanged. Neutral source controls are separate from real payment or consumer qualification.

Managed notifications (Source successor): a missing or blank delivery-kind binding now refuses with a named diagnostic instead of silently simulating a queued local delivery. Explicit local and SMTP selections retain their contracts; runtime cache reuse cannot bypass the binding check. Source regressions do not establish physical delivery or selected-profile adoption.

Signal replay authorization (Source successor): memory and PostgreSQL resolution authorizers run before retained terminal responses. The HTTP gateway uses current read authority for replay in the existing store transaction, preserving one-time action-grant retirement and the original committed receipt. Denied replay cannot disclose the result or rerun finalization. Trusted low-level receipt callers retain their existing responsibility; no new grants or receipt authority are inferred. Physical/backend and consumer adoption remain separate.

Native startup coordinates (Source successor): recognize ordinary Node22 native accessor stacks under unchanged captured formatting and bounded DATA name/message properties. Custom stack/name getters, custom formatters and proxy receivers remain uninvoked; optional stack processing cannot suppress the existing failure frame. Only bounded artifact-local coordinates are emitted, not raw stacks. This supports owner-local first-failure diagnosis without changing error identity, cause or fatal handling.

Web artifact input binding (Source successor): validate the producer-declared application against the selected application before host inference, executable capture or output mutation, for current and legacy manifests and paired browser output. Captures bind that application in their identity/scope. Same-file aliases remain compatible; a nearest manifest for another application refuses with a fixed value-free code. This is declaration matching, not proof of build provenance, startup repair or serving performance.

Local fatal-frame diagnostics (Source successor): retain the child's last fixed startup phase in the same validated exception frame, separately from asynchronously delivered parent phase observations. Missing legacy fields remain absent; full-value redaction and existing frame caps apply. A separate nonenumerable owner-local 8 KiB stderr suffix preserves already-emitted native stack output after streaming Secret redaction, without invoking Error accessors or adding private text to the public DTO. Exception identity, cause, fatal handling, readiness and authority are unchanged. Actual startup diagnosis and compatible artifact adoption remain separate.

Local startup diagnostics (Source successor): retain fixed private-provider construction/validation/variant refusal codes and validation frontiers through the existing public failure observation. No provider identifiers, messages, stacks, arbitrary causes or new runtime authority are exposed; thrown validation/freeze identities and constructor cause links remain unchanged. Actual normal artifact adoption and original startup remain separate.

Readiness failure diagnostics (Source candidate): the existing exact-error reader projects explicit child-frame availability and its already-recorded fixed exception category, allowlisted runtime code and validated error SQLSTATE. It exposes no message, stack, coordinates, identity or private output and grants no execution, Ready or unique-cause proof. Compatible artifact adoption and actual startup repair remain separate.

Warm-footprint diagnostics (Source candidate): distinguish a refused supplier file sealed only as an asset from an unlisted supplier module through fixed path-free check labels, including the strict durable server codec. Both remain ineligible; this does not change the execution seal, module grants, loader delegation, roots, currentness or lifecycle. Compatible compiler/server adoption, actual application repair and serving measurements remain separate.

Discovery bundling (Source candidate): normally resolved physical local/workspace modules stay in the bundle for bare as well as relative imports. Physical node_modules vendors retain external CJS/UMD semantics. No loader read root, eligibility, currentness or authority guard is widened; actual consumer adoption and serving qualification remain separate.

Provider dependency discovery (Source candidate): base-token private constructors retain their private-runtime marker through named bindings, matching the full public reader. No default binding, extra operation, constructor execution or credential authority is inferred.

Local API (Source candidate): a passive startupObservation getter distinguishes authority admission, application startup, Ready commit and optional query compiler initialization without reading error contents. Frozen terminal history survives close; qualification and actual consumer adoption remain separate.

Maintained identity runtime (Source candidate): optional verified-evidence
association replaces attributes or narrows expiry while preserving identity,
audience, roles and trusted context. Current workspace authority is established
afresh; association failure cannot become a session fallback or anonymous query.
No default profile wiring, live identity or consumer qualification is implied.

First root refusal (Source successor): the fixed cold producer captures only
path-free root-family/parent/specifier relations and emits them at discovery
through its existing bound observation channel. Explicit required-warm mode can
then fail before artifact emission; ordinary cold remains compatible. Raw
operands stay private, and containment/currentness/retirement are unchanged.
This supplies diagnostic context, not the actual Original95 repair or a serving
measurement. New focused qualification and normal artifact adoption are pending.

Required warm admission (Source correction): after the real cold compiler has
joined and issued its result, a missing/unavailable footprint or absent unit
reference refuses before parent inventory completion, parsing and lowering.
The closed observation survives; failed allocations remain charged. Ordinary
cold mode and all positive artifact/unit/currentness checks remain intact. This
is not a cold-eligibility repair or a measured serving improvement; focused
controls and installed performance are qualified separately.

Warm baseline refusal (Source correction): an unavailable cold footprint or a
legacy footprint without its original unit reference is refused before parent
body capture and warm-owner allocation. The fixed child distinguishes that
refusal from a later manifest-open failure. Cold startup, original unit proofs,
roots and deadlines are unchanged. Qualification, underlying cold-capture repair
and a new serving measurement remain pending.

Cold footprint diagnostics (Source correction): a root refusal retains its
aggregate check and adds only which existing containment predicate failed:
normalization, lexical roots or physical roots. Short-circuit order, file I/O,
root policy and refusal remain unchanged; no path, unique historical cause or
warm eligibility is inferred. The durable closed writer shares the vocabulary.

Query initialization failure projection (Source successor): localRuntimeQueryCompilerInitializationFailure reads the exact returned compiler failure without traversing Error text, causes or private objects. It exposes closed owner/startup/watchdog labels and the parent await frontier, granting no execution or timeout extension. Capture it at the owning failure callback before serialization; old errors/artifacts acquire no evidence retroactively.

Local parser batching (Source preparation): the normal API dispatcher can reuse
one loaded parser for the existing descriptor batch and rotate at a joined
member boundary before clipping the next timeout. No member retry, relaxed
child wall, cached resolver, execution grant or measured speedup is implied.
Qualification and a new artifact remain pending; existing artifacts are intact.

Local mutable state (Source correction): generated receivers with declared
actors or schedules receive stable state paths under the API-owned operational
root, scoped by application and profile. The original generation cwd and full
inventory checks remain intact. This wiring does not change provider selection
or establish a historical cause, successful startup or serving measurement.

Local watcher entry (Source preparation): the same detector is available through
the declared focused CLI subpath without importing command routing. It starts
no watcher on import and grants no controller ownership. Normal CLI artifact,
installed behavior and automatic serving remain unqualified.

Retained generation diagnostics (Source descendant): the original inventory
comparison can report fixed-family change counts without paths, member names,
digests or contents. It still refuses the same mismatch and supplies no new
reuse, baseline, runtime or execution permission. Historical writer attribution
and application startup remain unproved.

CLI source detector (Source descendant): the root exports the existing polling
watcher and its options for an API-owning driver. Import starts no watcher;
detector close joins detection while the original API still owns accepted
updates and shutdown. Normal artifact/automatic serving qualification remains
pending, with no new warm-lifetime or controller adoption grant.

Fresh blocked startup (Source descendant): an existing admission is validated
with the first full under-claim selection, avoiding a preceding issuer pass.
The post-observation full proof and all original claim/currentness/frontier/CAS
guards remain. New records retain their original admission path. No cache or
measured performance improvement is claimed; normal qualification is pending.

Local dev listener policy (Source descendant): `--exclude-native-port <port>`
is repeatable and Local-only, validates through the existing API host policy,
and reaches the same controller used by the polling watcher. It grants no port
ownership, session attachment or new update tier. Standard tests, installed CLI
adoption and automatic serving performance are not yet qualified.

Native listener exclusions (source candidate): API hosts can declare at most256
unavailable/reserved TCP ports through localRuntimeListenerHostPolicy. The
existing deterministic native allocation excludes them together with concrete
provider ports; no workload map, dynamic fallback or listener ownership is
granted. Captured policy participates in cache/retention/cohort identity. The
full pre-effect freshness guard is unchanged. Current tests/types, exact
artifact adoption and real application qualification remain separate.

Kratos provider evidence (source candidate): authenticateEvidence exposes the
same session verification before canonical application fields are constructed.
authenticate reuses that path and retains its existing context/role semantics.
The method does not itself issue admission or complete the Starter projection
hook. Source controls, standard types/tests, exact adoption and real provider
qualification retain their separate scopes.

Ory cancellation (source candidate): forward session request cancellation to
the maintained transport, refuse already-cancelled fetch dispatch, and withhold
late responses after cancellation. Existing authentication/role semantics and
transport guards remain. Inert Source controls are separate from ordinary
vertical/types, exact artifact adoption and real identity qualification; no
Starter projection hook or new authority is selected.

Compiler discovery callback provenance (source correction): source-root
footprint discovery bundles use the same nondurable-location rule as isolated
discovery. Authored locations and callback contents remain in graph reproof;
no graph-digest or admission check is disabled. Source regression evidence is
separate from artifact adoption, application startup and warm-update qualification.

Canonical compiler retirement (source contract): a service-stop rejection
still attempts the existing child join while retaining its writer on uncertainty.
An actual no-PID error/close can be recorded as failed DATA without inventing
native identity, lifecycle success or physical custody. Producer/decoder pairs
remain exact and unknown joins refuse. See
[the private custody contract](docs/compiler-canonical-child-custody.md).
Current artifacts, native execution and serving qualification remain separate.

Local DEV watcher diagnostics (source candidate): the existing watch-policy
and retired-watcher refusals have entries in the public diagnostic catalog and
can be explained by the CLI. A package-scoped diagnostic-family update preserves
unrelated catalog entries and rejects existing cross-package conflicts; full
public inventory verification remains required. The watcher policy and error
text are unchanged. Exact artifacts, CLI integration and serving performance
remain separate qualification.

Compiler emission failures (source diagnostic contract): retain only closed
phase/category/check DATA through the compiler-owned Result, emission bridge,
bound child reply and passive tracer. Per-compilation sealed scopes prevent
reused Error identities lending stale attribution. Existing execution-file
compatibility and all admission/currentness/retirement guards remain. No unique
historical cause or installed/runtime/serving qualification is inferred. See
[the diagnostic contract](docs/compiler-emission-failure-diagnostics.md).

Owning journey completion (unqualified source): a deadline returns an immutable
failed/pending observation while retaining original setup, context, cleanup and
finalization promises. `joinJourney(originalResult)` observes the same completion;
cleanup retries and dependent teardown await actual settlement, and late resource
registration is sealed only after application drain. Joined JavaScript is not
provider/resource absence or lease-release authority. See
[the lifetime contract](docs/journey-execution-lifetime.md). Ordinary source gates,
exact artifacts and consumer adoption remain separate.

Source-derived re-export facades (unqualified source): Vite partitions
canonical UI imports reached through the selected entrypoint's static re-exports.
Each module keeps only its original names/aliases for already published handles;
it does not receive the extending module's full namespace. Ordinary browser
dependency-zone, selected graph/catalog, generated-file custody and runtime
admission checks remain. Exact current source gates/artifacts and original
consumer build/serving qualification remain separate; see
[the facade contract](docs/vite-facade-bootstrap.md).

Versioned authoring/review skill (unreleased source): `@applik8s/dev` includes
one package-owned `skills/applik8s-authoring-review/SKILL.md` and focused construct
reference, discoverable through an optional package-relative catalog entrypoint.
The default catalog release matches the owning 0.9.0 package; explicit release
labels remain accepted and do not attest compatibility. Guidance checks exact
consumer artifacts, classifies friction before assigning fixes, and preserves
public API, authority, transaction and lifecycle boundaries. Package-discovery
checks and skill validation are separate from behavioral evaluation, publication,
editor installation and actual consumer adoption; no runtime guarantee changes.

Fresh loopback host-port observation (unqualified source): distinguish local
binding occupancy from unrelated established non-loopback or remote-port-only
matches. Preserve all local listeners plus any-state loopback/wildcard conflicts,
bounded complete field parsing, silent no-match and fail-closed diagnostics.
Untyped workflow/workload listener ports retain host-wide local occupancy.
No port reservation, process adoption, signal, historical unique cause or native
Ready is inferred. See [the observer contract](docs/local-native-host-port-observation.md).
Ordinary synthetic regressions and exact artifact/native adoption remain separate.

Helper-local dependency aliases (unqualified source): opaque ordinary calls
reached through different authored helper functions retain distinct graph-only
keys when local spellings coincide. Original functions and source scopes are
unchanged. Root/same-scope ambiguity, runtime-factory aliases, decorated handles,
nominal-only model/query operations and object-operation observations retain
closed conflicts. The additional weak guard only prevents alias relaxation; the
owning operation registries remain authoritative. See
[the source contract](docs/callback-lexical-dependency-aliases.md).
Ordinary regression, emitted artifact and consumer HTTP evidence remain separate.

Managed relational actor attribution (unqualified source): run, repeatable-read
snapshot and observable transaction install the existing canonical admitted
actor and causal requester with transaction-local settings before application
work. Missing or malformed principals explicitly clear both values. Snapshot
isolation remains the first SQL statement; nested snapshots reuse that context.
Scope bindings cannot overwrite the two reserved actor settings. Admission,
roles and change-delivery scopes remain unchanged. Recording-adapter regression
and exact artifact/consumer adoption evidence remain separate.

Compiler-owned toolchain compatibility successor (unqualified source): select
esbuild 0.28.2 exactly for the compiler, with matching workspace direct
requirements. Ordinary consumer resolution, compiler declaration, API/native
pair and supplier publication must agree; all existing byte, Node tuple,
ambient-override, ownership and currentness refusals remain. Preserve consumer
security overrides instead of downgrading or patching installed packages.
Maintained lock resolution, affected QA, exact artifacts and installed adoption
remain required. A prior toolchain refusal is not a SQL migration or Ready
result. See [the installed contract](docs/local-dev-installed-compiler-unit.md).

Local DEV watcher queue correction (unqualified source): a failed update reports
once without retrying that batch; later authored saves already queued during
the update continue serially. Explicit owner close or abort retires the queue,
and aborted updates do not emit late error notifications. Inert fake-clock
regressions and same-controller API-route failure/recovery controls are
prepared. The Ready message states the API operation claim, without promising
that changed native processes retain their identity. No filesystem watcher,
native update or serving performance is qualified by this source change.

PostgreSQL migration diagnostics (unreleased source): existing psql phases
retain the selected planner action and a bounded SQLSTATE-only observation,
with unknown on missing/conflicting/over-limit output. SQL, credentials and
server messages remain unretained; restricted authority and joined retirement
are unchanged. See [the diagnostic contract](docs/postgres-migration-failure-diagnostics.md).
Source tests do not reconstruct historical causes or qualify live migration.

Inferred command policy publication (unreleased source): refuse automatic
browser publication when a selected model command needs application-policy
authorization that the inferred gateway cannot supply. Use the existing
authored public gateway authorizeCommand callback; deliberate authored policies
and canonical grant/public checks remain. Optional transactional beforeCommit
does not substitute for transport policy. See
[the owning contract](docs/inferred-command-policy-publication.md).
Neutral graph QA, packed adoption and live qualification remain separate; no
role/bootstrap or current consumer authority is changed.

Deterministic cron calendar correction (unreleased source): restricted
day-of-month and day-of-week fields match either day; unstepped wildcard day
fields retain the other restriction. Accepted single-start steps extend to
the field maximum, while explicit ranges remain bounded. Missing list/range
endpoints refuse instead of becoming zero. Public injected-clock regressions
cover occurrence admission and duplicate suppression; authoring controls cover
malformed fields. See
[the numeric cron contract](docs/application-schedule-cron-matching.md).
Affected QA, exact artifacts and provider/consumer qualification remain separate;
this is not M2 latency or live scheduler evidence.

Generated aggregate Kubernetes clients (unreleased source): use the existing
mounted service-account CA pattern with certificate verification enabled, fresh
CA reads and closed missing/empty trust failure. The neutral transport tests use
inert filesystem/HTTPS adapters; no live cluster or serving qualification is
claimed.

Prepared callback lookup DATA (unreleased source): verified syntax records
use the existing offline, decoded-length- and SHA-256-checked JSON renderer
in its no-memo mode; replay table text is not retained across compile scopes.
Exact decoded records, frozen preparation inputs, independent source/profile
reproof, source-change refusal and lookup-only behavior stay unchanged. This
prevents credential names inside stored syntax text from entering the whole-
bundle credential scan as incidental plain literals. Actual materialized
callback code is still bundled and scanned; no credential kind is granted,
ignored or added to agent projections. Source/component and exact packed
consumer qualification remain separate.

Neutral protected-transaction qualification, 2026-10-23: the maintained real
PostgreSQL two-connection regression passes the public-before-private lock
frontier, protected recording-time/receipt equality, restrictive principal and
workspace RLS, and retained replay after eligibility withdrawal. PostgreSQL
17.10 completed clean fast shutdown. This qualifies that isolated source
component with its controlled principal and injected loader; generated HTTP
reader admission, application readiness, consumer adoption, full CI and serving
performance remain separate. No runtime authorization or release is granted.

Durable command authorization JSON comparison (unreleased source): compare
Canonical JSON v1 of the actual JSON-persisted evidence, preserving owner,
grant, input, context, target, expiry and array order. Optional undefined fields
are absent exactly as in stored JSON. Malformed, cyclic or unserializable
non-record evidence refuses comparison. Existing receipt IDs and admission
observation times remain excluded; no role, permission, reader purpose or
retained result authority is added. Affected ordinary QA and exact consumer
adoption remain pending; this is not the full scoped aggregate contract.

Physical point transaction fences (unreleased source): serial model commands
and transaction participant get/insert/patch/delete use the same physical
table/identity advisory lock, including absent rows across handler bindings and
logical aliases. Existing same-binding legacy keys remain for rolling workers;
different old bindings remain outside the new shared fence until upgraded.
Participant lifetime is rechecked after each wait. This is not a range/phantom
lock, protected post-lock clock, composite identity or independent receipt-read
contract. Ordinary affected regressions, current types/lint, real PostgreSQL and
exact consumer adoption remain unqualified for this source slice.

Bounded generation inventory reads (unreleased source, unmeasured): overlap
at most sixteen descriptor reads within one inventory observation. Entry/byte/
depth admission limits, original ownership/currentness and full byte hashes
remain fresh. Accepted reads join on every traversal failure; a read failure
cannot become an optional budget fallback. No proof/digest/identity is cached,
no proof call is removed, and no serving-time improvement is claimed.

Starter billing read-state correction (unreleased source): product billing/usage
and research billing templates hide cached or unknown details and controls
until the existing query SDK reports ready, non-stale, error-free data. Failed
reads offer bounded read-only Retry and cannot assert an earlier billing action
had no effect. Mutation authority/inputs are unchanged. See
[the presentation contract](docs/starter-billing-read-state.md); generated
consumer, browser and runtime qualification are separate.

Model command revision preconditions (unreleased source): conventional model
commands accept optional expectedRevision/idempotencyKey invocation metadata.
The same locked command kernel retains revision rejection, policy and durable
replay; staged and synchronous nested routes preserve the precondition. Legacy
adapters refuse unsupported metadata. No new SQL authority, packed consumer
qualification or serving performance result is claimed. See
[the maintained contract](docs/managed-revision-invocation.md).

Native query preparation attribution (unreleased source): closed numeric
phases separate fresh artifact/baseline proofs, maintained workload lowering,
replacement checks, launch context/proofs and full-value comparison. Every
proof and comparison remains fresh and in order. These nested inclusive
observations are not exclusive CPU partitions or a measured latency gain.

Unreleased lowering and runtime intrinsic correction: Node deployment lowering selects native SHA through
the focused deployment-contract/value-digest condition; portable default/root
digests keep the same canonical policy. No digest, nominal membership or
currentness result is cached. Runtime structuredClone and standard error
constructors are source-resolved dependencies; authored bindings win and
ambiguous shadows remain refused. Source, packed conditional resolution and
consumer performance qualification remain separate; no latency gain is claimed.

Starter budget participant correction (unreleased source): generated reserve
and settle callbacks fail when a declared policy, reservation or ledger client
is missing. Ledger writes remain awaited before reservation state changes;
missing clients cannot be interpreted as absent policy or a completed write.
Existing absent-policy and terminal replay behavior, admission rights and model
transaction ownership are unchanged. Packed generation and database/consumer
qualification remain pending; this is not a current cohort or M2 timing result.

M2 selection digest reuse (unreleased source, unmeasured): the native query
selection callback computes its prepared workload digest once for its three
synchronous selection fields. The selected lowerer still re-proves the nominal,
recursively frozen workload before that block; no filesystem, credential,
authority or currentness observation is cached across calls or awaits. This is
not a new cohort, serving-time result or consumer qualification.

Public package mode correction (unreleased source): fresh public files are
written and permissioned through the same exclusive-creation descriptor, 0644
or the two declared CLI bins0755. Existing files refuse, including both reviewed
ancestor-replacement windows. Directory-token normalization was removed before
execution. Full/focused copying, fresh provenance and fixed derived writers use
that creation boundary; pre-pack mode checking is read-only. Public-template
copies retain their existing selection and opaque byte-forwarding role. No
installed file, old archive, runtime/private context, ambient umask or consumer
guard is changed. A new build/pack and normal-installer correspondence gate are
still required; 6222's consumer mode refusal remains open.

M2 metadata scheduling candidate (unreleased, no measured saving): installation
layout observes at most sixteen metadata members concurrently instead of four.
Every accepted batch still joins before ordered consumption or refusal; all
original descriptor, ownership, link, namespace, package and currentness checks
remain. No completed filesystem observation is cached or skipped. The released
6222 private-Postgres development cohort is unchanged; this descendant is not a
new serving-latency or consumer qualification.

Application-private PostgreSQL effect-boundary correction (source candidate,
not released): the source-owned Alchemy executor now supplies its nominal
application workloads' admitted native connection records to the same private
provider classifier used during compilation. A provider-only invocation keeps
refusing without that evidence. The earlier 915b cohort could compile and admit
a private slot but refused activation with
LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID. That failed result is preserved;
new native SQL qualification and exact-cohort consumer intake remain required.
No image-admission, credential, lifecycle, graph or authority guard is relaxed.

Application-private PostgreSQL candidate (source only, not released): Local
admission and workload lowering can classify an infrastructure-free application
provider only when every private Postgres alias matches the caller's selected
consumer/provider/environment connection. Admission supplies admitted native
connections; lowering supplies only connections present in that workload.
Missing, conflicting, foreign or undeclared slots remain refused. This adds no
URL fallback, Secret projection, credential grant or lifecycle change. Source
qualification, exact packed intake and original consumer adoption are pending;
the neutral 054890f8 warm-edit result does not qualify this descendant.

M2 source follow-up (unqualified, no new serving timing): installation layout
canonical walks share only an already pending ancestor lstat in this invocation.
The shared promise removes itself on fulfillment or rejection before consumers
resume; later reads always perform fresh I/O. Every canonical path, link,
ownership and deadline check remains. Completed filesystem/currentness results
are never cached and the fixed batch width remains four.

Native query lowering now compares the original artifact-array identity after
both strict binding/byte/metadata reproofs. Those reproofs already return their
same nominal array after validating fresh projections. Equal array clones now
refuse instead of passing structural equality; unrelated workload/value
comparisons are unchanged. No byte owner, credential or authority proof is
skipped. Source gates passed 119 cases across six FULL affected files, with one
explicit opt-in profile skipped; compiler FILTERED types passed. These include
settled-read freshness and deletion-removal controls, stricter array-clone
refusal with both reproofs retained, and existing nominal API/byte-owner cases.
The generic 68-package typecheck footer is not whole-workspace CI. Installed
qualification and a controlled performance measurement are still required; no
speedup is claimed. Live qualification is currently blocked by observed installer IPv6
connections stuck in SYN_SENT while IPv4 registry access succeeds. Host network
settings and installer policies have not been changed. M2 work continues.

M2 metadata scheduling follow-up (source tested, not built or packed): the
installation layout reader joins batches of at most four independent member
metadata observations and consumes them in the original sorted order. Every
canonical ancestor, link, ownership, descriptor identity and post-read check
remains; no filesystem, resolver or currentness result is cached. Started work
is joined before failure returns, and a failed batch starts no later batch.
Package/application code is never evaluated by this DATA inventory.

The source gates passed 11 layout cases, including actual-reader serial versus
batched digest comparison, later mutation refusal, completion ordering and
failure joins; compiler FILTERED types passed. The separate cold-handoff source
gate passed 38 cases (one opt-in profile skipped), compiler/server FILTERED
checks and a semantic removal control reproducing the serial-slot wait without
starting a compiler child. These are source results, not installed runtime or
latency qualification. A bounded profiler on the preceding closed c338 reader
observed 2.538/1.757/1.815s per layout, with filesystem/kernel work and main-thread
idle prominent. It does not prove a speedup from this change or uniquely explain
historical timings. Next qualification must include all warm samples, unchanged
sibling incarnation and a successful structural cold comparator on one tuple.

M2 source follow-up (unbuilt/unpacked): a root eligibility decision requiring
ordinary cold compilation now joins only its already-owned persistent compiler
writer before returning the decision. This releases the shared compiler slot;
historical serving/publication byte holds remain until original Ready or joined
close. Pending decisions keep their writer. Failed retirement is sticky and
withholds the cold continuation. Later requests on that retired root continue
through cold, and cannot re-prime or adopt a new warm source. No compiler-slot
width, timeout, claim, byte/currentness or native authority policy is widened.
Current c338 observed warm saves were 82.233/62.679/53.928s; all served changed
responses with beta incarnation unchanged, but two miss60s and the following
cold comparator timed out. Joined close/release is complete; no overall M2/CP2
qualification is claimed. The shared-slot cycle is source-derived; unique cause
of that actual timeout remains unproven pending regression/next qualification.

M2 source follow-up (unbuilt/unpacked): warm footprint bootstrap now hands off
from its fixed30s IPC fence to the remaining already-decoded initialization
budget before expensive unit opening; overlap keeps an independent own-group
fence, and the original parent deadline remains unchanged. Cold bootstrap stays
30s. A fixed pure parent-watchdog preload adds genuine cold load observations
for the warm main dependency without relaxing byte/format/resolution/currentness
checks. The ecfc refusal last observed compiler-unit-open; its exact cause is
still unproven, and this source batch has no new serving/SLI/DEV qualification.

- Source candidate: warm initialization refusal diagnostics now retain the first
  closed comparison reason (baseline, observation, bytes, load format, resolution
  or currentness) through the existing error-only process phase channel. Unknown
  error values remain opaque. All original checks, caps and retirement rules
  remain required. This diagnoses the b120 startup refusal; it does not fix or
  qualify warm eligibility or serving, and has not yet been built or packed.

- Source candidate: installed runtime-footprint read roots now use the existing
  own-installation location constructor to select its canonical `node_modules`
  store, rather than an isolated compiler peer's `../..` directory. Workspace
  behavior stays the same. The installed consumer parent and arbitrary siblings
  are excluded; full byte, metadata, ownership, loaded-module and currentness
  proofs remain mandatory. This is part of the pending TypeKro discovery batch,
  not an installed eligibility or serving qualification.

- Source candidate: the compiler's static checkpoint now traces the maintained
  authoring SDK's TypeKro dependency surface through a dedicated static-only
  entry. Discovery already anchors these dependencies to the compiler; planning
  exports alone omitted public factory barrels. The entry is never evaluated by
  the checkpoint. Complete byte, asset, module, ownership, currentness and size
  proofs remain required; unknown/opaque/native code is not whitelisted. Source
  qualification, a new physical pack and installed footprint proof are pending.
  This is not M2-capable or a new serving/performance qualification.

- Generated Local Node bundles now search the authored entrypoint's normal
  ancestor `node_modules` directories before compiler-owned dependency roots.
  Nested entrypoints and API output outside the project no longer omit an
  application dependency that normal Node discovery can resolve. Resolver,
  source/currentness and artifact ownership checks remain required. This source
  repair is not yet a new installed serving or performance qualification.

- Source candidate: cold compiler footprint startup now reports only its closed,
  correlated phase. A failed compiler retains that last phase alongside existing
  exit metadata; no exception text, source path or stderr is forwarded. The 30 s
  bootstrap and all compiler/currentness/retirement limits are unchanged. Missing
  telemetry is inconclusive; a SIGKILL alone does not identify its cause. This
  diagnostic path has not yet been selected or run on a rebuilt artifact.
- Experimental Local `--dev-tier query-body` now passes both required issuer
  options (`localDevQueryRefresh` and `localRuntimeOutputReuse`). Default and
  qualification tiers remain unchanged. This is source wiring, not whole-CLI,
  installed-serving, consumer, default-DEV or latency qualification.

- Source candidate: layout v2 separates dependency-member metadata from selected
  execution content. It no longer hashes every unrelated top-level payload in
  the declared dependency closure. Selected executable/data/native members keep
  complete checkpoint/seal byte proofs and the existing 256 MiB ceiling;
  unknown loads remain cold. Unselected member metadata is not a content proof.
  No new installed execution, default DEV, serving or consumer qualification is
  claimed by this source change.

- Private, unselected compiler toolchain preparation can publish an owned
  native-helper artifact only from exact supplier-published bytes and matching
  API metadata/program. It does not chmod or invoke the source executable,
  enable a loader/process route, or qualify M2 for installed consumers.

- Compiler-unit checkpoint preparation checks the native helper ownership
  and permissions before every static build, including its first invocation.
  Unsafe executables refuse; no installed permission is repaired or relaxed.

- Source-only native issuer hashing uses Node SHA-256 with the unchanged
  deployment canonicalization policy on every call. It caches no input, file
  or authority proof. Serving latency on this source has not been measured.

- Source-only automatic query-body DEV wiring now connects one root compiler
  to the existing API update/Ready/close path under the explicit default-off
  host option `localDevQueryRefresh: 'root-query-body'`. It derives query/source
  from owned files, preserves cumulative bodies within one gateway set, and
  cold-compiles early ineligible changes. Full preflight, credentials, claims,
  selected identity and Ready remain mandatory. Cross-gateway edits stay cold.
  The bounded host retention defaults and boot/publisher ceilings are documented
  in the lifetime map. The CLI option is source-wired but has no new live automatic-route qualification,
  release or consumer application timing credit is claimed for this source batch.
- Unselected root-query producer preparation now uses the existing quiescent
  staging lifecycle, complete cold-source reconstruction and bounded composite
  discovery reproof. Only nominal complete-root emitter scopes may switch query
  targets; legacy target guards remain. No automatic DEV/API/CLI enablement or
  new live qualification is claimed by this source-only batch.
- Shared private cold query-body tables independently classify the supported
  subset and reconstruct complete current overlays, including earlier edits and
  cold restorations. Unsupported captures remain frozen/cold; nominal tokens,
  descriptor reproof and complete relevant emission are still required. This is
  source preparation only; it does not enable automatic DEV or root-wide IPC.
- Private root parent preparation derives the edited query from cold captured
  locations and reads actual fixed module files. It checks every source module,
  retains prior shared-gateway bodies, joins accepted reads on close and latches
  failed currentness proofs. A distinct bounded root request carries dense
  source ordinals, with a digest binding all module bytes and the selected query.
  The legacy single-module receiver refuses that request shape. These source
  components remain unselected by the compiler child, native API and CLI.

- Private root source bookkeeping now stages one cumulative proposal without
  changing committed source. Nominal adoption/discard checks reject foreign,
  copied and stale tokens; complete private source rows use fixed ordinals.
  This metadata object cannot commit or prove application Ready, retire bytes
  or processes, or release a claim. Its API/IPC caller remains unselected.

- Source-only cumulative query preparation independently compares complete
  captured body sets with the cold module template. A shared-gateway scope
  applies all supplied current bodies belonging to its one nominal selected
  artifact set, requires every relevant writer and checks module bytes before
  and after use. The existing aggregate 64-write bound remains. This does not
  select root-wide compiler IPC, Ready adoption or automatic API/CLI refresh.

- Source-only preparation for cumulative query edits retains cold callback
  identity while rebasing syntax positions and current module digests. A sibling
  callback edit refreshes every retained overlay in that module; stale, cloned
  and foreign origins refuse. These private syntax values prove neither Ready
  nor disk/closure/authority currentness. Multi-query emission, Ready adoption
  and automatic API/CLI refresh remain unselected; the different-query refusal
  is retained.

- Private M2 query qualification can continue body edits of the same query
  through the existing API update queue. Only the exact post-Ready compiler
  facade is eligible; old handles/candidates refuse. A successful successor
  retires preceding prepared bytes, and an ordinary cold Ready joins old query
  work and writers before releasing byte references. Uncertain retirement keeps
  custody. Other queries still require a cold checkpoint to avoid replaying
  old siblings. One neutral 35304 lifetime served two manual warm edits in
  47.545 s and 45.469 s, preserving the sibling incarnation, followed by an
  88.916 s public cold control and joined close. Warm caches and a 39.401 s
  prime were excluded. These dependent observations do not qualify independent
  roots, a public API/CLI DEV tier, workflows, UI HMR or consumer applications.

- Warm-query compiler requests now forward a bounded, correlated numeric child
  phase snapshot into the current update observation. Diagnostics grant no
  authority and do not change scheduling, request deadlines or proofs. Child
  unit-proof spans were 16.402/12.483 s and bundling spans 2.857/3.415 s in that
  neutral lifetime. These inclusive observations are not exclusive CPU costs.

- Source-only Local compiler input snapshots now reuse only their own deeply
  immutable data copies and binding digests. Caller objects still undergo full
  validation; no runtime origin, filesystem or currentness proof is cached.
  This does not enable DEV or establish a native speed improvement.

- Source-only M2 parent preparation now computes deployment-value SHA-256 with
  Node crypto at three Node-only pipeline modules, preserving the portable
  contract's exact canonical JSON policy and digest bytes. Every reproof and
  authority/credential/currentness check still runs; nothing is cached. The
  inert profile identified portable hashing as its largest sampled cost, but
  covered only 53% of the native parent's CPU. Native latency savings and DEV
  eligibility remain unproven.

- Source-only M2 diagnostics now time query request, preparation/reproof, full
  preflight, selection/private/runtime-source proofs and native lowering using
  closed numeric observations. The first complete neutral native chain at
  8cd081eb served a warm edit in 113.291 s versus 81.091 s for its public cold
  update, while preserving the sibling process incarnation. The 60 s target
  is missed; 109.830 s was preparation, 3.138 s apply/readiness and 0.271 s Ready
  commit. No speedup, consumer application eligibility, repeated-private-edit, CLI/DEV,
  workflow or release qualification is implied. Existing authority, credential,
  closure and currentness checks are unchanged.

- Source-only M2 public query launch proofs now recognize the exact query-child
  execution projection beside one declared ApplicationHost. The façade stays
  assigned to its host; no parent execution ID is synthesized. Child-only proofs
  require a public gateway with queries, no subscriptions, exact unique query
  membership, genuine lowering and unchanged byte/layout/private-input checks.
  R1 on f543f3a0 published in 25.85 s and passed the whole-text module screen,
  then exposed this metadata mismatch. No served-edit or native credit yet.

- Source-only M2 callback-leaf gateways now use the existing closed PostgreSQL
  query factory. Selected captured identity leaves with no constructor, SQL or
  private-provider dependencies omit their unused file/SQL helper library and
  filesystem import. The same selected constructors, validators, profile switch
  and evidence admission remain; constructor/credential/dependency identities
  retain their existing path. The final module/location screen is unchanged.
  The efddb65b native attempt refused resolver before apply in 29.61 s; its
  retained bundle still contained legacy PostgreSQL filesystem capability.
  No new native run, serving proof, original eligibility or DEV enablement yet.

- Source-only M2 output assembly now binds the cold capture request to the
  exact footprint retained by that native baseline owner. Warm descriptors must
  carry that same footprint; missing/changed/unrequested capture data and all
  other envelope drift still refuse. The neutral regression was RED before the
  fix. The c2ab8a80 native attempt primed successfully but refused before apply;
  its generic diagnostic does not establish this defect as the live cause.
  Tracer diagnostics now name only closed output-set/native-lowering checks.
  No native rerun, DEV enablement, served-edit or unchanged-PID credit yet.

- Private native query compiler initialization failures now retain closed
  startup and bounded watchdog fields through the API and neutral tracer.
  No raw cause/path/stack is forwarded; an imminent notice is advisory and
  never establishes readiness or joined retirement. Source-only diagnostics.

- Source-only warm M2 closure reproof now joins full supplier-unit checks
  before and after each closure, avoiding sixteen repeated full checks per edit.
  One edit still owes four full content/layout proofs; app hashes, resolutions,
  runtime loads and deadlines remain unchanged. No metadata-only trust cache.
  Late/nested scopes refuse, failures join the final check. Not selected or served.

- Source-only M2 compiler-unit file reproof now joins up to eight descriptor
  reads concurrently while retaining ordered digests and every existing byte,
  path, identity, ownership and timeout check. Refusal joins accepted work.
  No currentness cache, deadline extension, DEV selection or serving claim.

- Source-only M2 diagnostics add metadata/witness/read usage at the existing
  bounds. A real-Node compiler census finds an unsupported undefined file-load
  format before capacity; the larger partial graph also exceeds metadata/row
  budgets and attempts a Worker during import (blocked, not started). The
  compiler-unit/app-witness split is a documented redesign, not implemented or
  selected. No cap, app guard, runtime authority or released cohort changes.

- M2 cold-footprint refusals now retain finite subphases, observer checks,
  witness-miss and target-class counts through the private DTO. No paths or raw
  causes are added. Actual warm discovery has matching/unexpected-load tests
  and a call-removal control. The 211b0349 compiler gate was unavailable and
  joined cleanly; its exact cause remains unproven. No guard is weakened, no
  additional run is authorized by this source batch, and no DEV/serving or
  unchanged-PID qualification is claimed. Validator fingerprint inputs unchanged.

- M2 footprint successor keeps the scope module's first load under the hook;
  real Node22 preload/control cases reproduce the old refusal and pass the new
  ordering. No cached-module exemption. Ambient cwd is no longer a read root.
  Node22 require.resolve supplied no hook witness in the component: non-builtin
  require rows now explicitly omit eligibility; the helper refuses them too.
  Actual warm loaded-byte/format/resolution verification has positive, negative
  and guard-removal tests. Full compiler/native eligibility remains unproven;
  even builtin-only warm edits require a complete cold footprint, and lazy
  supplier loads stay cold. No new pack, DEV selection or served-edit claim.

- Source-only M2 cold transitive runtime footprint replaces warm recapture.
  The default-off cold compiler observes actual Node loads, retains immutable
  file/resolve/load rows through its joined result, and the production warm
  closure rechecks original descriptor hashes, external subsets and fresh Node
  resolution. Fixed boot/proof deadlines and joined resolver retirement are
  wired. This NEW process/loader path has not been built, selected or run; old
  cohorts lack its cold baseline. No CLI enablement, pack or served-edit claim.
  See docs/local-dev-external-footprint.md for limits and the required next gate.

- Source-only Local/AWS-local source detection now polls by default (250 ms),
  satisfying the sprint's no-fsevents requirement. Conflicting polling overrides
  refuse before compilation; accepted decimal intervals are 25..1000 ms. Explicit
  watcher close retires its queued debounce and joins one transport close; already
  accepted updates remain owned by the API. These changes do not enable warm DEV
  or replace compiler currentness proofs. New CLI diagnostics remain experimental
  pending registry synchronization at the next integration checkpoint.

- Source-only CLI route coverage now checks AWS-local reaches its existing
  supervisor/Alchemy callbacks without selecting the Local native API. The test
  uses pure planners and mocked lifecycle/process boundaries, not provider intake.
  The lifetime module map traces API-owned web and migration lowering separately.

- Local CLI review follow-ups delegate provider-ready admission to the same
  API's complete application startup and retain its Ready checks/refusals.
  Removed the unused runtime-capability bridge; no supervisor fallback is added.
  Legacy retain-only help now states the refusal and missing migration route.
  Source-only inert tests do not qualify migrations/web commands or native intake.

- Source-only M2 closure diagnostics: private query boot refusals preserve
  finite closure subchecks through the existing bound phase channel, using a
  supplier-owned latch rather than exception text. The tracer shares that
  contract. Acceptance, currentness and retirement rules are unchanged. This
  does not retrospectively diagnose the second attempt beyond its retained
  `source-closure / transport` observation or establish a warm served edit.

- Callback-batch review follow-ups add only a preparation-invariant comment,
  tests and documentation: frozen callback inputs, state-profile branches,
  mid-batch binding refusal and equal-byte grant replacement are covered.
  No runtime acceptance or process/credential path changes. Pre-checkout diff
  manifests are retained; no reset/stash/delete or CLI-route selection occurred.

- Source-only compiler callback preparation now reads selected private provider
  branches in one synchronous batch with exact graph proofs before and after
  materialization. All per-provider plan/binding/runtime checks are unchanged;
  a changed graph returns no private branches. Neutral 38-provider proof count
  is 38 -> 2; no original-application wall-time improvement or DEV qualification
  claimed. This private authority read requires focused review before selection.

- Source-only Local CLI routing: every selected Local graph now uses the existing
  API-owned Alchemy application controller, including PG-free/server-free graphs;
  updates stay on its public cold path and never fall back to LocalSupervisorPlan
  string-equality reload. No warm CLI selection or native qualification claimed.
  Legacy retain-only transitions refuse before compilation instead of being
  ignored. AWS-local and historical supervisor-oriented CLI fixtures still need
  migration; retained status/reset behavior is unchanged.
  Reload/retry and host/output routing fixtures now mock API/daemon boundaries;
  three historical real-build admission fixtures require explicit opt-in and an
  injected current canonical claim, and remain unqualified for a live run.

- Source-only compiler batching: private-provider alias collection reads its
  bindings with one exact canonical graph proof per synchronous batch. Caller
  iteration happens before the proof; returned bindings are immutable. Later
  reads still re-prove the graph. The real-source profile identified this
  caller, but no optimized original timing is claimed. Not built, selected,
  packed, released, DEV-enabled or warm-serving qualified.

- Source-only M2 tracer follow-up: retain closed fixed compiler bootstrap
  frontiers and make its owned receipt pointer independent of reporter policy.
  The first actual native tracer reached Ready/readback but refused at priming;
  root cause remains unproven and no warm serving number exists. A warm
  successor now refuses another private edit until a public cold checkpoint,
  preventing replay of the original baseline. No DEV enablement or release.

- Source only, unselected M2 handoff: exact Ready issuer query preparations now join existing claim/selection/cancellation and API private-input adoption, with held baseline bytes and joined cleanup before storage close. No compiler execution, actual apply, DEV route or warm serving metric is delivered.

- Source only: workflow candidate/reproof bridges are no longer compiler-root exports. The focused experimental `/local-workflow-qualification` subpath serves the same native issuer fences; this is import narrowing, not a JavaScript authority sandbox or DEV enablement.

- Source only, unselected CP1 workflow preparation: the actual joined manifest
  now supplies the candidate artifact/container metadata to the same native
  lowerer. A shared query/workflow comparison preserves siblings and the target
  node's provider, scope and lifecycle. Returned prospective declarations have
  no native Ready, API validation or private-file adoption grant. No process
  starts; workflow bootstrap/drain/version/PID qualification remains open.

- Source only, unselected CP1 native candidate reads: the existing selected
  owner can join up to 4,096 candidate UUIDs as sequential pages of 128 under one
  captured generation/credential fence. Loss withholds the aggregate. Empty or
  present roots never prove engine idle; separate SQL snapshots are not one
  transaction. No native bootstrap, DEV or workflow restart is enabled.

- Source only, unselected CP1 candidate reproof: the exact native result can
  re-enter its original compiler writer and full completed byte inventory through
  the existing issuer claim/selection/cancellation/close join. Copies and foreign
  roots refuse before byte I/O. This is descriptive provenance, not a retained
  launch pin, workflow bootstrap/drain proof, public DEV route or release.

- Sprint source only: native issuer close now requests cancellation of its

- Source-only private CP1 issuer connection: exact-generation Ready bookkeeping now preserves one sticky claim fence, and candidate compilation uses the existing issuer cache join/signal/custody path with claim and selection observations before/after. Ordinary controllers do not select it; live workflow drain/version/PID qualification remains open.

- Source-only CP1 interoperability: one internal/opaque compiler root bridge accepts an exact native Ready root for candidate compilation, derives all graph/private/path data internally, and retains its historical hold on uncertain retirement. Raw helpers stay private; no public DEV or workflow-launch route is enabled.

- Source only, unselected CP1 continuation: private native workflow candidate preparation now uses the existing owned cold compiler and complete-byte inspection, with owner-loss checks and unchanged historical custody. The issuer cache can join non-cached work; no native caller/DEV selection, actual workflow drain or PID qualification is delivered.
  existing cold compiler and joins that operation before storage close. Cancelled
  queued work cannot later spawn; a late successful reply cannot issue completion
  after owner loss. Exact child/group retirement and sticky uncertainty remain.
  If compiler retirement is unconfirmed, close refuses with the closed
  `LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=compiler-retirement` and
  preserves byte-owner custody. Do not report close success or release claims on
  that outcome. No real-child gate, whole-close deadline, retry/reap route or
  workflow DEV qualification is claimed; parent I/O can still delay close.

- Sprint source only: a private native Hatchet history-page candidate reuses
  selected credential/currentness and the existing bounded read transport. It
  requires explicit workflow UUIDs/floor, keeps evicted work visible and refuses
  out-of-scope/malformed responses. Empty pages never prove idle. No public route,
  engine query, normal admission selection or workflow DEV activation is added.

- Sprint source only: workflow causal observation planning refuses mismatched
  hosted execution kinds, missing/wrong handlers and foreign-provider hosted
  members. This is metadata consistency, not a workflow-idle or DEV receipt.

- Sprint source only: maintained Hatchet constructors privately associate the
  exact returned workflow runtime with its existing dispatch identity. An owner
  can bind that object before dispatch without receiving the hidden factory;
  copied/wrapped objects and late adoption refuse. This does not register a
  generated owner, close engine/child/signal ingress or enable workflow DEV.

- Sprint source only: the private Hatchet dispatch barrier can bind an exact
  SDK-client factory before any new mutation constructs a client. Fresh clients
  share its fence; conflicting ownership and earlier observed unbound dispatch
  refuse adoption. Accepted provider continuations use an explicit private
  tracker, so reentrant public calls re-check admission. Result waits and
  attach/observation/cancel stay outside dispatch drain. Normal clients/factories
  remain unbound; this does not fence engine ingress or qualify workflow DEV.

- Sprint source only: location screening distinguishes a static object-literal
  key such as `{ global: digest }` from a variable reference. Shorthand, computed
  keys, values, bindings and methods still refuse the closed dangerous names;
  builtin/resolver policy is unchanged. Native reuse/DEV remains unqualified.

- Sprint source only: notification local delivery, normalization and delivery
  gate now live in internal runtime modules shared by the unchanged public
  exports. Idempotency, validation and rate policy are preserved. No generated
  producer, optional SMTP closure or M2 qualification is claimed.

- Sprint source only: billing runtime now uses the same simulated adapter from
  an internal runtime-only module instead of importing its authoring barrel.
  Public factory identity and behavior are preserved; this does not qualify an
  emitted query closure or enable DEV/M2 reuse.

- Sprint source only: an exact joined cold compiler result retains its
  immutable parent input snapshot. Decoded/copied results and caller descriptors
  cannot issue baseline metadata; no warm completion or launch grant is added.

- Sprint source only: same-issuer complete baseline byte holds survive Ready
  retirement without making the old workload reissuable. References are capped,
  re-proven through real pins, shared safely and joined on owner close.

- Sprint source only: parent query publications retain complete actual
  destination inventories (including assets and materialized modes), compared
  with source file rows. These are data, not cold generation or execution grants.

- Sprint source only: later warm-output composition must reprove the exact
  parent-issued candidate, same graph/compiler envelope, current module bytes
  and actual published pins. Copies, stale revisions and closed owners refuse;
  close joins accepted reads. No cold completion, DEV/native or M2 grant.

- Source only: relational search treats identity-free model `invalidate`/`reset`
  journal records as incremental replay barriers. Checkpoints before the latest
  selected-model barrier require the existing authoritative snapshot rebuild
  (`APPLIK8S_SEARCH_REBUILD_REQUIRED`); scalar row changes retain their behavior.
  The barrier is observed in the same SQL statement even outside a bounded page.
  This can rebuild the full index after a shared mutation; no invalidation is
  skipped, row identity invented, or RLS/grant changed. Generated workers already
  expose the caught error in private `/ready` JSON `lastError`. Source/inert-driver
  and in-memory PGlite SQL verification is not native PostgreSQL or
  original-service qualification.

- Sprint source only: the private request session now uses the data-only
  parent copy path. Stage frames require a real owned writer pause, held through
  publication and advance. No actual isolated IPC/process completion, authority,
  DEV/M2 capability or unchanged-PID qualification is supplied.

- Sprint source only: query staging can cross a data boundary without copying
  nominal composition. Parent-selected paths use the same unchanged physical
  naming code as emission; child frames contain only bounded ordinals/digests.
  Independent parent byte proofs and real pins remain mandatory. Actual IPC,
  remote writer quiescence, native/apply and M2 qualification remain open.

- Sprint source only: a private in-process request driver connects the real
  query producer and pinned byte publisher using closed nonce/binding/revision
  frames. Wrong/overlapping/replayed requests and mismatched acknowledgements
  refuse; source/graph/pins are rechecked before completion. This is not a
  persistent child, isolated IPC, generation/apply receipt or DEV/M2 capability.
  A missing acknowledgement still holds close until the future process fence.

- Sprint source only: actual query byte publication now pauses the warm staging
  writer and joins accepted builds before reading. Source-owned producer entry
  and builds refuse during that section; close joins it. This is cooperative
  in-process quiescence, not isolated completion, custody or DEV selection.

- Sprint source only: changed query contexts can be byte-published via the
  maintained atomic publisher with real pins, bounded snapshots and closed
  diagnostics. Unchanged descriptors keep their paths. This in-process storage
  component does not issue cold compiler completion, launch paths or authority;
  isolated request/publication and lifecycle qualification remain open.

- Sprint source only: staged artifact observations reuse the bounded file
  inventory visitor under an owned private root; ordinary generation roots
  remain 0700 and data observations cannot issue joined inventories or launch.

- Sprint source only: a new private query rebuild invalidates prior staging
  descriptors before writing, even if the rebuild fails. One producer per body
  preparation prevents overlapping attempts sharing completion. This supplies
  no rollback, file custody, launch grant or DEV/M2 eligibility.

- Sprint source only: same-owner reactive output composition keeps every baseline
  sibling and includes all changed query copies after source postchecks. It is
  staging metadata only; joined generation/pin/authority/native validation gates
  remain required and DEV/admission do not select it.

- Sprint source only: the private warm query owner binds its first edited
  target. Repeated edits to it are allowed; target switches and old-baseline
  replay require a checkpoint before writes, preventing loss of earlier edits.
  Partial emission requires an owned warm scope. Multi-target DEV is unqualified.

- Sprint source only: private query-body preparation now checks the edited
  module's bounded raw bytes and named/descriptor identity before and after
  emission. Stale/torn/replaced sources refuse with closed checks; this does
  not prove helper/resolver/toolchain closure, custody, DEV eligibility or M2.

- Sprint source only: private Local query-body preparation selects every
  affected generated gateway copy and retains per-artifact warm contexts.
  Unsupported inline/specialized/runtime-only copies require a checkpoint.
  Full authority graph and normal cold emission stay intact; partial output
  is not an admission manifest, selective apply or M2 qualification.

- Sprint source only: the private warm reactive owner now serializes and joins
  whole accepted producer preparations before context disposal. Closing allows
  accepted work to finish, rejects new/escaped work, and preserves uncertainty
  for hung work or disposal failure. No DEV/admission selection is enabled.

- Sprint source only: a private nominal query-body candidate now feeds the
  actual Local run-module writer while preserving the baseline evaluated graph.
  Scope/concurrency/target guards refuse uncertain preparation; DEV/admission
  do not select it. No affected apply, workflow or M2 qualification is claimed.

- Unreleased source: the existing selected-owner exact-run workflow GET now
  bounds ignored aborts and stream reads; cancellation is best-effort and never
  treated as provider completion. No new route/scope or DEV eligibility.

- Sprint source only: workflow registration emission shares a complete compiler-
  declared task/signal-task/workflow/saga roster with private DEV planning. A
  separate declared-caller scope includes upstream work without widening the
  replacement set; neither metadata structure proves engine idleness.

- Sprint source only: an unselected private Hatchet SDK-client dispatch barrier
  joins actual supplier dispatch completion beyond provider timeouts. Normal
  clients remain unbound; this is not a full engine fence or worker-idle proof.

- Sprint source only: a private, unselected Local reactive build owner connects
  real query/stream producers to bounded esbuild contexts for one unchanged
  graph and fixed output/options shape. No public DEV mode, affected-process
  replacement, warm compiler lifecycle or M2 qualification is claimed.

### DEV body lexical-scope guard (unselected source)

The body-candidate preparation now refuses scope escapes and newly unresolved
global names using a bounded virtual TypeScript binder. The maintained static
handler reference classifier is reused without changing its behavior. App code
and helper imports are not evaluated or loaded; actual import resolution, full
capture/envelope/currentness and lifecycle proofs remain pending. This enables
no DEV API, fast update, workflow replacement or M2 eligibility. New globals,
receiver/private state and module-sensitive constructs require a checkpoint in
this first tier. No validator closure input or fingerprint changes.

### Early execution-file policy validation (unreleased source)

Completed query artifacts apply the composition map policy and strictly recheck
their declared execution files before later emitter batches/families. A second
check runs after debug packing, before storage and parent handoff. Present
contracts are never repaired or omitted; ownership, link, mode, digest and
currentness checks remain unchanged. Diagnostics add closed stage/check/member
fields and omit nested filesystem causes. The exact closed projection survives
compiler Result erasure and bound child IPC; arbitrary messages are rejected. Ten-query source red/green coverage
uses inert bundling; the real-bundler/parser checkpoint is prepared, not run on
this source head. The released 070d256e already fixes image-excluded map selection;
this successor closes the early-validation gap, not original-admission proof.

### Local DEV body capture preparation (unselected source work)

The experimental provider extension runtime adds a pure dependency inspection
result distinguishing empty/resolved/unresolved capture preparation. The existing
optional helper is compatible. Compiler body candidates can reuse only identical
captured helper declarations and resolution roots; new/unresolved captures take a
checkpoint. This does not provide a DEV API, authority receipt, warm graph owner,
selective restart or workflow drain proof. No validator closure input changed.

### Execution-file contract and diagnostic source-map policy

Generated execution-file contracts now include source maps only when the runtime
or OCI build actually includes them. Image-excluded diagnostic maps can be
removed by disabled-map policy or losslessly packed in the debug capsule without
leaving a dangling execution-file declaration. Runtime-included and packed maps
remain strict byte/mode/ownership-checked inputs; missing declared inputs still
refuse before native preflight. Refusals now name a closed inventory family,
index, check and file kind without filesystem paths or authored values.
Rebuild affected artifacts; old dangling contracts are not silently repaired.
This is a producer/policy consistency fix, not M2 reuse qualification.

### Warm parser parent-death watchdog (unselected source prototype)

Private batch protocol v1alpha2 carries the remaining processing budget. A small
independent Worker watches a dedicated parent-lifetime pipe and a bounded clock;
its event loop can retire its own parser/helper group when parser JS is blocked.
Node22 ppid is not polled because it is a fixed data value. No outside PID can be
selected and no application/credential data crosses the pipe. This is source
work only: induced parent-kill, self-deadline and actual helper retirement gates
remain mandatory before DEV selection. Kernel scheduling/signalling uncertainty
is not an absence proof. The full one-request admission path stays unchanged.

### Warm preflight batch prototype (source only, not selected by admission)

A separate private parser entry can validate up to 128 ordered members with one
loaded parser/helper group. Exact member and batch bindings, per-member monotonic
deadlines, a ten-minute processing/queue ceiling and the existing heap policy
remain; joined retirement has its separate existing five-second budget. No
partial success escapes: parent return joins child close and exact group absence.
Every member still checks actual bytes and execution-path imports. Native full
admission/update still uses the unchanged one-request entry. Real-child/helper,
Node22 differential and cold/warm timing qualification is reserved for CP1 before
DEV selection; no performance or persistent application-graph capability claimed.

### Parse-only lexical proof cache (source; warm service not enabled)

A bounded process-local cache retains only successful lexical checks keyed by
independently hashed bytes and module format. Every request still performs byte
checks and fresh actual-path import resolution. Failures, paths and resolver
results are not cached. The current native child still handles one request, so
this alone claims no native speedup. Warm-service/process lifecycle and real
Node22 differential gates remain for the integration checkpoint.

### Iteration attribution: inclusive process CPU

Compilation phase rows optionally carry closed numeric `processCpu` user/system
milliseconds plus measured/unavailable call counts, through compiler IPC and the
durable progress sink. These include all threads in that process, exclude helper
processes, and overlap for nested/concurrent phases. Missing/regressing samples
are counted as unavailable, never measured zero. They do not identify V8 JS or
filesystem wait and do not change compilation, admission or readiness.

### Fixed-backing development intake: operational limits

The probe guard is process-local. A concurrent probe in another process sharing
one private root can refuse as QUARANTINED; use one owning issuer/lifetime per
root. A failed/crashed probe blocks later fixed-backing admission in that root
until exact owner disposition. No cold sweep or blind retry is supported.
Callers must always await issuer close: it joins probe retirement and rethrows a
failed check; the passive observation alone is not failure delivery or authority.
These limits apply to the b2935840 development artifact tuple. No original60
cleanup, historical-race reproduction or stable-release qualification is claimed.

### Local development sprint plan

See `docs/local-development-iteration-sprint.md`. Warm compilation and affected
workload replacement are planned, not enabled. Existing full update/checkpoint
semantics and default-off reuse remain unchanged.

### Fixed-backing probe observation

The public pending/result admission observation now includes
`fixedCapacityHostProbe: { state, elapsedMs }` when the selected host probe runs.
It is a passive process-local diagnostic, not a new probe or authority/readiness
proof; it remains readable after close. The durable compilation sink protocol is
unchanged. Intake owners can retain the public admission result.

### Fixed-backing follow-up: joined probes and quarantine

Issuer close now aborts and JOINS any in-flight disposable host probe, preserving
its failure. A failed-create empty skeleton is removed with rmdir only; incomplete
retirement records a private quarantine diagnostic and nonempty prior probe
folders refuse a further probe in that root. No public sweep/cold adoption or
Original60 physical cleanup is added. Operators must preserve the directory and
join close, then request an exact-custody disposition; no manual detach/delete.
The public probe is recorded in the preview contract inventory. Retry exhaustion,
missing attachment visibility, foreign UUID/device changes and lease loss are
covered by neutral regressions; late foreign refusals retain their own code.

## Unreleased: fixed-backing settlement and early host health

Fixed-capacity Local images wait for asynchronous attach/detach visibility under a
30s settlement budget, with capped backoff and at most three fully re-proven
nonzero-exit detach attempts. Successful detach is never redispatched. Repeated
mount/detach calls revalidate exact custody. No force, foreign adoption or retained
data deletion is added. Closed controller diagnostics name member, phase,
attempts, elapsed time and command exit class.

A public disposable host probe supports a seconds-first check before admission;
the native issuer also invokes it after fixed-backing selection and before runtime
emission. Selection still requires discovery. See
`docs/native-local-fixed-backing-settlement.md` for bounds and cleanup limits.
The original60 exact invocation and OS cause are unproven. Its multi-provider root
remains quarantined: the PostgreSQL-only retirement API cannot certify its cleanup.
This is development-intake work, not original replay/recovery qualification.

### Private M2 issuer qualification bridge (unreleased source only)

A source-private qualification scope captures the existing bounded generation
policy at the real issuer constructor, then passes it to the same owned output
lifetime. The normal issuer remains without retention; explicit reuse is still
required. No public controller option, request field or environment selector is
added. This enables a future maintained API/PID gate, not M2 production use.
Real producer/Worker/SQL/response/PID qualification remains open.

## Unreleased: runtime wrapper follow-ups

Command input, task-operation input, Valkey projection and workflow-message runtime
boundaries preserve closed SDK schema code/context locally. No HTTP error payload,
authority or retry rule changes. Saga input/output now preserve the exact TypeError
prototype and message prefix while forwarding the same closed fields. Ordinary
Saga mismatches now also carry `code: SCHEMA_INVALID` and an empty immutable
`context`; budget refusals carry their closed budget code/counts. Output validation
still follows commit. The seven compiler-template families call the closed copier
through a focused generated-runtime subpath. Whole emitted-entry execution/build/intake
and remote/provider transport forwarding remain open as detailed in
`docs/query-schema-artifact-compatibility.md`; Standard Schema tool issues retain
their library-shaped message list. The earlier ten-site sweep was not complete.
Other wrapper/emitter files are outside the validator fingerprint closure.

## Unreleased: bounded structural keyword work

The SDK source successor charges enum/uniqueItems canonical-key traversal,
copying/comparison, string length/format inputs and regex operand products against
`min(4,000,000, 16 × measured input+schema nodes+bytes)` per validation. Exhaustion
returns `SCHEMA_VALIDATION_BUDGET_EXHAUSTED`, `reason=keyword-work`, with a saturated
maximum+1 observation. Valid but expensive inputs may refuse. Object insertion
order no longer changes enum/uniqueness equality; numeric -0 equals 0. Mismatch
messages omit full enum values/pattern text. Wrapper diagnostics retain the new
closed numeric fields. Recursive evaluation and input-size policies are unchanged.

This is estimated work accounting, not a CPU deadline. Regex compilation and
backtracking, support diagnostics/reference traversal and native/Proxy work remain
unqualified; existing body-size and synchronous-timeout caveats still apply.
This source successor changes the full v4 protocol fingerprint and requires
rebuilding all captured/generated artifacts when released. It is not in042ff638,
not built/packed or qualified against an original service, and grants no M2 credit.

### Validator source fingerprint (unreleased successor)

The source protocol is now `applik8s.jsonSchemaCallable/v4+sha256:<digest>`. The
digest covers the full static owned runtime-import closure of the SDK validator
and query compatibility corridor, including ArkType reference normalization and
the bounded error helper. Only the protocol literal's own data bytes are masked;
executable initializers refuse. Canonical full builds check this before deleting
output or starting tsc. Refreshing the source fingerprint changes the actual
runtime protocol value; editing a separate test pin cannot preserve an old value.
This is compatibility metadata, not authority or a JavaScript sandbox.

The released042/v3 tuple and Original59 intake are unchanged. This unreleased
successor would refuse v3 artifacts and require another complete matched rebuild.
Source-only fixture gates are preparation, not rebuilt Worker/packed/original
qualification. Per-keyword CPU charging remains open.

### Schema wrapper observations (unreleased source)

Remaining SDK-result wrappers in query, reactive partitioning, structured
generation, installation, trusted-context, managed status, ClickHouse and task
query paths now preserve the same bounded closed code/context as model messages.
Generated callable failures retain the observation through nominal query-prefix
wrapping; unknown callable exceptions stay unchanged. Acceptance/refusal, message
prefixes and provider ordering are unchanged. No remote/provider serialization
qualification, new retry policy or CPU-cost bound is claimed.

### Validator freshness follow-ups (unreleased source)

Kubernetes ApplicationHost inference/emission now refuses stale web validator
protocols before executable reads or output mutation, including no-query hosts.
The Local QUERY-named code is retained for diagnostic compatibility and covers
all captured hosts. Managed-model bundle metadata is gated despite having no
Local reader. Source pins bind v3 review to the validator and work-policy bytes;
a real pipeline stamp assertion awaits the next claimed build/test window.
Other schema wrapper transports and per-keyword CPU charging remain open.

### Model schema budget observations (unreleased source)

Model input/event/output validation failures retain the existing message prefix
and now carry the closed SDK schema code plus a bounded immutable scalar
`context.schemaValidation` copy. Full versus incomplete sizing is preserved;
extra context and payload data are excluded. Real model input/send controls
prove refusal before SQL/key/broker effects. Provider/remote error transport is
unqualified. Request-entry comments/docs identify existing byte caps and the
uncapped Fetch/other reactive paths; synchronous per-keyword CPU remains uncharged.

### Validator artifact freshness v3 (unreleased source)

The callable semantic marker advances to v3. Native captured web hosts require
it even without query nodes. Current compiler bundle publication records the
validator protocol, and shared executable inventory refuses missing/v2/future
cohorts across generated query/command/workflow and the other JS families,
operator dispatchers and standalone hosts before executable access/preflight.
Empty non-executable bundles remain compatible. Exact bytes, source currentness
and execution authority checks remain required. Rebuild all generated/captured
artifacts; a label is compatibility metadata, not proof of arbitrary hidden code.
Source-only tests use an inert parser; no rebuilt Worker/native qualification or
stable release is claimed. The released c9c3cfda tuple is unchanged and stays v2.

## Recursive structural JSON validation (source qualification)

The recursive evaluation-count allowance now scales as `min(10,000,000, 16 × (valueNodes + schemaNodes))`,
replacing the fixed 10,000-call payload limit. Iterative bounded sizing records
value-free node/UTF-8 counts without a stringify copy or accessor invocation;
measurement and recursion depth retain independent safety limits. Ordinary
100,000-element recursive JSON and the neutral 6,751-node public-field probe pass;
pathological repeated validation still refuses with
`SCHEMA_VALIDATION_BUDGET_EXHAUSTED`, the first path and typed work observations.
In c9c3cfda, counts survive historical model wrappers in message text; structured
wrapper propagation is added only by the unreleased source section above. Untyped null behavior is correct and whole-union
enums survive normalization; explicit OpenAPI nullable compatibility remains.
This is not a CPU deadline or total-work bound: enum/deep equality, uniqueItems
serialization, string scans and JavaScript regex work are not separately charged.
Request paths still need their own body-size policy and deadline; large admitted
inputs can block synchronously for seconds. See `docs/json-schema-validation-budget.md`.
Matching generated/captured artifacts
must be rebuilt; packed intake and the original operation are unqualified.

### Basic Local query SQL boundary (unreleased, unqualified)

Basic Local query gateways use a maintained narrow SQL/Drizzle adapter that keeps
native clients, pending-query control state and transaction capabilities behind
recursive facades. Temporal/JSON codecs and normal Drizzle error causes are
preserved. The compiler scopes only that adapter's postgres dependency to a
deny-only filesystem port without rewriting vendor source. Other application
imports retain ordinary resolution. Advanced query consumers and cloud modes
keep the prior SQL path.

This changes basic Local emitted SQL code independently of opt-in process reuse.
The new runtime subpath is preview/experimental; source/inert-wire tests do not
qualify real PostgreSQL, an emitted bundle/Worker or an original API/PID update.
No M2-capable release is claimed, and reuse remains default-off.

### Selected query execution-file comparison (unreleased source, default-off)

Query closures that already pass the conservative module/location screen can
compare strictly verified selected entry/map/build-control bytes instead of
generation bookkeeping. The digest also binds restart comparison; missing
metadata retains complete-context comparison. Complete generation pins still
reprove every file. Builtins now use an explicit supported set; unknown modules
keep fresh paths. Real PostgreSQL queries remain resolver-ineligible, and the
real-producer/Worker/API/PID gates remain open. This is not M2-capable.

### Runtime-file and root-progress review follow-ups (unreleased source)

Optional execution-file recording omits metadata on permission-policy refusal,
including umask 002 or an existing shared writable context, without chmod of
existing inputs. Present contracts still verify strictly; links, detected byte
mutation and I/O failures still refuse. Omission grants no reuse eligibility.

Parent compilation progress now carries closed `generationRoots` counts and
explicit pin/candidate-cap clean-fallback counters/reasons into the existing
update getter and private diagnostic sink. Counters describe the session's last
recorded events, not lifecycle authority. Failed/uncertain preparations keep
pins until joined owner close and can still exhaust the cap; only healthy
committed predecessors retire. Policy remains default-off and real-producer,
resolver/native/PID gates remain open. This is not M2-capable.

### Joined root pin retirement (unreleased, default-off source)

The internal generation owner releases predecessor-only pins after full apply
and a current Ready commit. Pending/uncertain roots stay held; unchanged origins
remain referenced, and retired byte candidates must re-pin and rehash. A clean
quota fallback retires its predecessor without an old-path grant. Other cached
workload lookups are removed, so source reversion cold-compiles rather than using
released pins. Generation/byte allocations remain lifetime-bounded. The current
root conservatively retains one validation-generation pin. Real query resolver,
producer/Worker and unchanged-PID gates remain open; this is not M2-capable.

### Runtime-file observation ownership (unreleased source)

Recording and verifying emitter-managed runtime files now require effective-user
ownership and refuse group/world-write or special permission bits on the context
and selected files. Links and changed bytes still refuse before preflight. This
hardens the data observation; it enables no reuse, resolver or execution authority.

### Local module-location process loaders (unreleased source hardening)

The opt-in reuse screen now treats direct process builtin/native loaders and
`loadEnvFile` as location-sensitive, including method capture. Such artifacts keep
fresh paths; environment reads are unchanged. This is narrow refusal hardening,
not complete resolver qualification or a sandbox. Real queries remain M2-ineligible.

### Emitted query runtime file metadata (unreleased source preparation)

Query producers now record optional `container.executionFiles` with exact selected
entry, payload, map, SQL and build-control bytes. The cloud bundle preserves it;
the native reader refuses a malformed present contract or changed listed files
before preflight. Legacy omission remains compatible. Tags, commands and file
placement are unchanged. This describes emitter-managed files, not arbitrary
native filesystem access or external module resolution. The M2 key and location
guard are unchanged: real emitted queries remain ineligible and this is not an
M2-capable release. Actual producer/Worker and original/API/PID gates remain open.

### M2 original paths for qualified closures (unreleased source only)

Optional generation retention can keep an already-qualified artifact at its first
original context, with complete context equality and old/fresh pin reproof. It
retains fresh runtime metadata and bounds the owner-local candidate index using
the explicit host inventory entry limit. Capacity keeps fresh paths without a
comparison proof; tampering refuses. No launch/location guard is relaxed.
The real emitted query producer is still ineligible; per-root pin retirement and
API/unchanged-PID qualification remain open. Public generation policy stays off.

### M2 artifact-context byte comparison (unreleased source preparation)

A nominal completed generation can provide a bounded per-context file comparison,
including assets, modes and empty directories. Fresh paths and changed siblings
compare independently; currentness still re-proves the full original generation.
This does not enable original-path execution or relax module-location guards.
Real query manifest/metafile differences and outside-context dependency proof
remain open. Source filesystem tests use an inert joined-writer receipt only.

### Local update diagnostic quota isolation (unreleased)

Updates now reserve their own bounded `update-observations` namespace, separate
from admission diagnostics. Each purpose retains at most eight permanent slots;
exhaustion reports retention-cap and keeps the passive getter available, without
consuming the other purpose's quota. No evidence is deleted or reservation reused.
Optional entry-size sampling is bounded and excludes symlinks. Queue/close
regressions preserve serving state and owning completion semantics. Native quota
handoff at 640a47f1 passed separately; this successor requires its own build and
Worker qualification before the combined pack. No latency improvement is claimed.

### Explicit Local source-update progress (unreleased)

The native owner controller adds passive `updateObservation()` with preparation,
apply and Ready-commit phases, monotonic timings and existing compiler counters.
It preserves the last success/failure after close and reuses bounded private
numeric diagnostics without joining their startup/flush. Old serving Ready status
is kept separate from pending preparation; update semantics and whole-graph
compilation remain unchanged. Original55 showed why admission/recovery snapshots
cannot stand in for explicit update progress; this source change has no new
original/native qualification or release claim.

### Local query workflow invocation composition (unreleased source preparation)

An internal generated-runtime helper composes current query receipt checks,
invocation-scoped observer facades and the existing bounded GET-only transport.
It captures selected metadata and retires facades on completion; receiver current
authorization remains authoritative. Ordinary query execution is unchanged.
Public authoring/emitter refusals remain until generated wiring and native gates
qualify this approved read delegation. No query workflow feature is released.

### Local query workflow reader projection (unreleased source preparation)

Compiler read-grant derivation and native caller projection now preserve an
invocation-only scheduling phase for query-only readers. Ordinary/mixed callers
keep startup-ready ordering; omitted phases remain compatible and unknown phases
refuse. Credentials/endpoints remain selected and workload-owned. The existing
query-workflow qualification refusal stays in place: invocation/authority wiring
and emitted/native gates are still pending. This is not a feature release.

### M2 optional retention capacity keeps clean compilation (unreleased source)

Generation/reserved-byte, initial inventory and active-pin limits now fall back to
fresh clean paths without reuse proofs. Invalid origin, changed-byte reproof and
owner/storage errors still refuse. Pins are point-in-time observations held until
joined issuer close, not immutable custody or per-root reclamation. No original-
path selector, default policy, native qualification or real-query M2 claim is added.

### Mixed generated query schema cohorts refuse (unreleased source, 2026-10-15)

Current callable JSON-Schema adapters carry an immutable compatibility version.
Query runtime refuses stale/missing/wrong/mutable versions before calling the
adapter; gateways check input/output schemas at registration. Ordinary ArkType
and normalized runtime schemas remain supported. Vite automatically stamps web
manifests, and native Local query graphs refuse stale captured builds before
migration inventory or bundling. Protocol metadata participates in source identity.

Rebuild matched generated query/search and captured web artifacts with the new
cohort. Old bundled code is not repaired by upgrading the controller. The stamp is
compatibility metadata, not authoring or operation authority. New closed refusals:
`APPLICATION_QUERY_SCHEMA_ARTIFACT_VERSION_UNSUPPORTED` and
`LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED`. Native intake and fresh
build/pack qualification remain pending. See
[compatibility and rebuild contract](docs/query-schema-artifact-compatibility.md).

### M2 native generation origin binding (unreleased source preparation, 2026-10-15)

Optional issuer-owned generation storage now preserves allocation and joined-writer
origin through native compilation, then binds whole-generation byte reproof to
fresh genuine workload preparation. Copied/missing-owner receipts and artifacts
outside the generation refuse. Unsupported placement retains the existing clean
path. The issuer has not enabled this optional storage policy, and no old-query
selection or filesystem/closure relaxation is introduced. Positive real-child and
actual native compiler-handoff gates remain pending a free host window.

### M2 issuer-owned generation pins (unreleased source preparation, 2026-10-15)

Optional internal generation retention now shares the existing output-reuse owner
and publisher lock. Explicit host bounds cover generations, reserved/observed bytes
and active pins. Only that owner's prospective allocations, joined writer and
complete inventory can produce retained tokens; copies, lock replacement and
changed original bytes refuse. Joined owner close invalidates pins without
removing output. Native selection remains unchanged/default-off. Actual compiler
closure/private-input proofs and real-query placement are still unqualified.

### M2 complete-directory inventory (unreleased source preparation, 2026-10-15)

A bounded private-directory observer hashes all regular files and records relative
layout/modes, including empty directories. Data-only output is not a completion
receipt. Completed-origin capture and byte reproof additionally require the exact
prospective allocation and joined compiler writer. Native reuse, outside-root
resolution/private-input proofs and issuer-lifetime pins remain open. No new
launch eligibility or default policy is enabled.

### M2 prospective generation custody (unreleased source preparation, 2026-10-15)

The clean generation allocator additionally retains nominal directory custody.
Only its exact allocation and the joined writer's matching completion may form a
completed-directory token; replacements, copies and ambiguous ancestry refuse.
This checks directory identity, not bytes, resolver closure or launch authority.
Native placement/reuse policy is unchanged and M2 remains unqualified.

### M2 joined writer completion (unreleased source preparation, 2026-10-15)

The existing isolated compiler records a nominal receipt for its original output
folder only after successful child and process-group retirement. Copies, decoded
replies and another directory refuse. This is writer completion only; generation
allocation/bytes, pins, resolution/private-input proofs and live placement reuse
remain unimplemented. The real query producer is still unqualified/default-off;
no location-sensitive builtin is permitted by this prerequisite.

### Query and trusted-context `summary` fields (unreleased source, 2026-10-15)

Valid query inputs, outputs and trusted contexts may contain an ordinary
`summary` field. Runtime validation preserves the original callable parser and recognizes
genuine branded ArkType error arrays instead of inspecting a data field. Generated
query gateways and search queries share one callable JSON-Schema adapter whose
invalid results throw a validation failure; invalid input/output
still refuses with its field diagnostic. Generated or captured query/web
artifacts need rebuilding to receive the adapter change.

This source fix has neutral regression/control evidence. Original public
query intake and a new canonical cohort remain qualification gates. It does
not establish the cause of the post-Ready transport reset or a missing model row.

### M2 closure screening (unreleased source preparation, 2026-10-15)

The internal immutable-launch location screen now returns a closed first refusal
class for the producer qualification receipt: import metadata, module resolution,
location-sensitive builtins, require/dynamic code, global-object access or process
location access. It returns no source text, import name, path or value. This is the
same conservative screen; an observation cannot mint a launch/currentness proof,
relax private-input fallback or enable reuse. The real emitted query character
gate and original unchanged-sibling-PID proof remain unqualified.

### Unreleased: additive stack execution currentness boundary

### Recovery execution budget and close intent (source implementation, 2026-10-15)

The Local native controller captures `recoveryHostPolicy: { attemptTimeoutMs }` before private-root writes. This is privileged host policy, never application, environment or HTTP input. The operational default is thirty minutes; an owner can choose another positive integer within the platform timer range. This owner-selected ceiling is not a promised recovery duration or a lease extension. A forward wall-clock correction can conservatively expire a still-healthy attempt; this is an accepted fail-closed consequence of counting suspension time. It applies to an actual serialized passive-recovery attempt, not cold admission or explicit source update.

Each attempt re-proves the original epoch before execution and after awaited boundaries, and checks both monotonic elapsed time and wall elapsed time (including a suspension). A failed lease is latched by the existing native authority and cannot be revived by a still-live attempt or an automatic successor claim. A late timer cannot grant late execution. Close cancels the active attempt synchronously, outside the serialized update queue. Keeper loss and attempt cancellation reach cooperative SQL/readiness transports; their owning queries, pools and process finalizers remain joined.

Attempt expiry blocks new create/start/connect and provider execution, while stop/remove/disconnect and retained-backing detach retain the original lease plus exact custody checks. Created container IDs are captured before a late creation result is refused as success. A completed identical migration may continue; attempting to start migration SQL anew inside recovery refuses with `LOCAL_RUNTIME_MIGRATION_RECOVERY_REEXECUTION_UNSUPPORTED`. New/changed migrations still require the existing admission path.

The execution fence remains connected through post-apply readiness and delivery of the controller Ready CAS result. The post-CAS attempt check refuses a late serving result, but it is not transactionally coupled to that durable write: close or expiry racing the awaited CAS can leave a durable Ready row while the controller fails and joins teardown. That row is not a live serving/currentness or re-admission grant; the failed controller refuses status/endpoints, and a successor must use a supported fresh operation or qualified re-admission subject to existing retained custody. No automatic retry, epoch reacquisition or row repair is implied. `recoveryObservation.attempt` exposes closed state/reason plus elapsed/budget only. A retained cancelled observation does not assert that retirement is still pending or has completed; use the separate close observation and owning join.

This is a bounded execution-intent contract, not a universal settlement deadline. An already-started uncooperative Docker/host command or finalizer remains awaited; no `Promise.race` detaches it and no timeout manufactures an absence/disposal receipt. `closeWithin()` may return `close-incomplete`; callers must continue the same close join and retain custody. A cancelled/failed recovery can end with a rejected owning close even after cleanup joins, leaving its failed frontier quarantined rather than granting re-admission. Normal close with no active recovery is unchanged. A failed lifetime requires a supported fresh operation or qualified explicit re-admission; no automatic epoch reacquisition occurs.

Source qualification covers the actual controller/SQLite over inert providers, real native root/Alchemy/SQLite over inert Docker, completed migration continuation with inert SQL, and real SQLite expiry as the suspension seam. It does not qualify OS sleep/wake, live Docker cancellation, original recovery or native PostgreSQL rollback. Canonical build/pack and original intake remain required.

### Passive Local provider probes under parent load

HTTP, object storage, JetStream, restricted PostgreSQL and Hatchet passive checks now share the same-frontier confirmation policy. Three timely negative/connection observations over at least ten seconds can request recovery. A proven stopped owned resource remains immediately recoverable; custody, identity, SQL role-policy and authentication-integrity failures remain hard refusals.

A timed-out, aborted, late or unavailable observation withholds Ready but cannot by itself authorize recovery. The existing sixty-second continuous-uncertainty ceiling still ends the lifetime if observation never becomes conclusive; it does not mark the service healthy or authorize destructive repair. A healthy later sample clears the pending episode. This protects against delayed probes during parent event-loop stalls; it does not fix or attribute that CPU starvation. The startup concurrency default remains four.

Source-owned provider observations contain only family/member digest, check, closed outcome, elapsed/deadline, and optional HTTP status or bounded SQLSTATE. They contain no URL, credential or driver message. S3 passive HEAD makes one SDK attempt per sample; explicit startup retry remains separate. A negative HEAD/404 is a negative response, not proof of absent data (permissions may hide existence), and grants no deletion authority. Late successful responses are still overdue.

The live regression uses a real signed HEAD and parent-loop stall against a labelled neutral HTTP peer, with the real controller and owned child. It does not qualify a real S3 engine, Docker custody, PostgreSQL or an original application's recovery.

The internal configured Alchemy stack accepts an optional captured
`assertExecutionCurrent` check in addition to its original lease guard. Provider
construction and apply frontiers check the original lease before and after that
callback. Expiry refuses before evaluation/planning or after effects; a caught
failure still cannot become a successful application result. Destroy retains the
original lease and existing provider fences, allowing authorized cleanup after
execution expiry while refusing actual lease loss. Omission preserves prior
behavior. This hook is not yet a recovery deadline policy and does not interrupt
an uncooperative pending effect or prove native resume/teardown.

### Unreleased: separate process execution and retirement currentness

The internal Local process provider can capture a distinct trusted
`assertRetirementCurrent` guard. Execution checks still gate configuration,
source, environment, spawn and readiness. Joined stop uses the captured retirement
guard; omission preserves the previous single-guard behavior. The native executor
supplies its original borrowed lease currentness explicitly for retirement.
This is groundwork for cancelling a recovery attempt without blocking cleanup
under a still-valid lease; no new timer or automatic retry is enabled.

Actual lease loss still forbids signaling. Such a scope can remain pending while
its child/stream observation joins; it is not completed teardown or authority to
release a scheduling claim. Source fixtures demonstrate an expired execution guard
with successful real-child close, and refused signaling after retirement lease
loss. No original recovery, whole-apply deadline or OS suspend test is implied.

### Unreleased: restricted Local PostgreSQL readiness joins claim-loss cancellation

Native initial and running restricted-role readiness now forwards the exact borrowed
claim-loss signal. Loss retires only that readiness call's owned ephemeral pool;
the query and connection retirement still join before rejection. No restricted
connection capability is issued after loss, including loss during successful-query
retirement. A simultaneous retirement failure remains a sanitized secondary cause.
Restricted-role SQL, role policy, credential handling and normal close timeout are
unchanged. This is another cooperative cancellation boundary, not a complete
recovery-apply deadline, suspend/resume policy or completed teardown receipt.

### Unreleased: opt-in Local query artifact placement (source preparation)

The privileged native controller/issuer option `localRuntimeOutputReuse` accepts
`'eligible-http-and-query'` in addition to the existing HTTP-only policy. Default
remains off. Selected generated query gateways may use the existing immutable
publisher and lifetime pins only after genuine lowering proves exact graph,
execution membership and artifact metadata. Copied contexts, foreign graphs and
metadata retargets refuse. The conservative source/layout/import proof is unchanged;
private-file/credential delivery and unsupported closures retain clean paths.
A query that exceeds the publisher quota gets no restart comparison proof.
Fresh runtime metadata and operation authority are required on every update.

This supersedes the earlier statement that native placement categorically excludes
reactive query artifacts. It does not supersede the open qualification gates:
real emitted-query eligibility, same-controller changed response with unchanged
sibling PID, original-service update/recovery/teardown, and measured cost. Current
neutral tests establish placement and lowering behavior only. No workflow/stream
reuse, compilation reuse, targeted apply or update speedup is claimed.

### Owned SQL pool cancellation on native claim loss (source candidate)

Hatchet operational-database readiness and framework-schema bootstrap now receive
the native claim-loss signal. Loss begins retirement of only their own ephemeral
postgres.js pool with its existing immediate-close mode, and the owning method
still joins the original query/transaction and one shared retirement promise.
Repeated close cannot start a second driver retirement. Lost authority remains
an authority failure and cannot become ordinary not-ready or a successful Ready
receipt. A Hatchet probe whose query succeeds but pool retirement fails now
refuses Ready through the existing value-free database diagnostic.

The bootstrap lock/DDL transaction, role policies and SQL are unchanged. This
adds no backend termination, administrator connection, data deletion, forced
Alchemy scope interruption, epoch reacquisition or lease-duration extension.
Actual postgres.js cancellation of a silent loopback connection is qualified;
real PostgreSQL rollback, original recovery, arbitrary migrations, other provider
IO and whole-apply terminalization remain unqualified. These changes are source
only until canonical build, pack, review and native intake.

### Native claim-loss notification (source candidate)

Native API claims now latch the first failed renewal/currentness/record CAS and
notify a source-owned `authorityLost` signal. Borrowed authority snapshots retain
that exact signal; readiness HTTP requests (startup and running checks) and
fixed-capacity commands receive it. An aborted probe remains an authority failure,
never an ordinary not-ready observation. Later record writes refuse, even if a
clock correction would make the old lease appear current again.

Cancellation still joins the original transport or command before returning.
The pending operation, keeper and SQLite store retain their existing retirement
order; notification alone never releases custody or grants cleanup. This is a
partial cooperative-cancellation slice, not bounded cancellation of all Alchemy
apply, SQL or provider effects. No automatic epoch re-acquisition, deadline/TTL
extension, process stop or retained-state adoption is added. Continue joining
after `close-incomplete`. Canonical build, packed intake and original recovery
qualification remain pending for this source candidate.

### Native close progress and bounded caller wait (source candidate)

Native controllers expose passive `closeObservation()` and `closeWithin(ms)`.
A bounded wait may return `close-incomplete` while the same owning close still
joins accepted work. This preserves custody and does not cancel recovery apply,
attest cleanup or authorize claim release. Joined errors retain their identity
and operation/retirement grouping. Snapshots remain readable during and after
close; elapsed terminal values freeze. This source candidate is not yet packed
or qualified on the original services. Recovery cancellation/resume is open.

### Query workflow invocation isolation (unissued source component)

The generated-query runtime has an invocation execution adapter that isolates
concurrent/nested query bindings, retires borrowed observer facades on every
exit, and fences entry and returned values against cancellation and monotonic
deadlines. Local observation transport now gives value-free errors for invalid
origins, signing failures, and interrupted response bodies.

This does not enable authored workflow observations. Early authoring/emission
refusals remain. Query factory composition, issued caller slots, endpoint-phase
cycles, complete emitted/native/original qualification and a reviewed pack are
still required. No read grant, worker/admin credential or provider effect is
issued by this component.

### Admitted provider-accounting SQL scope (source candidate)

Generated workflow accounting binds a fresh store to each admitted invocation.
Its reads and mutations install the selected, schema-validated trusted context
inside the same PostgreSQL transaction before accessing accounting tables.
Native model contracts now preserve that context schema. Required model access
is not weakened by a global database default; missing context refuses before
SQL, mismatched call/cost authorities refuse during compilation, and older
captured contracts without scope schemas require rebuilding. No role grants,
RLS policies, or caller-supplied accounting scope are widened.

Evidence is focused emitted-factory tests plus PGlite with the genuine usage
schema, generated FORCE RLS, and a NOSUPERUSER/NOBYPASSRLS role. This is not a
live native PostgreSQL/driver or original-application qualification. Canonical
build, packed-subpath checks, and frozen artifact review remain pending.

### Bounded Local query gateway builds (source candidate)

Local query gateways now use the same maximum-two-entry esbuild batches as
stream processors. Each entry remains a standalone executable with its own
scoped input/output metafile and generated artifact metadata; shared chunks
remain forbidden. Preparation joins before bundling, and colliding output paths
refuse before a gateway directory is written. Non-Local gateway builds retain
individual bundling. This amortizes parsing within a build; it enables no cached
authority, per-artifact reuse or unchanged-process guarantee. Real emitted-byte,
metafile and native gates remain pending; no original timing/RSS claim is made.

### Prospective native emission directories (source candidate)

Every new native compiler emission now uses an exclusively created private
runtime/<content-key>-<nonce> directory. An existing content key is never opened
for re-emission; exact active-issuer cache hits retain their original paths.
The caller must provide an existing canonical 0700 private root. Missing or
inaccessible roots refuse with LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID; the
compiler does not create or repair them. The runtime parent must also be owned
and canonical with mode 0700; foreign
symlinks/weak permissions refuse before the compiler child is launched. Existing
legacy outputs remain untouched. Failed/old output is not deleted or adopted,
so repeated misses can increase retained disk use; the measured per-generation
artifact budget and disk floor remain required. This is a prospective write fence,
not a complete query closure/pin proof or a source-update performance claim.

### Exact-generation reversion cache (source candidate)

An active native compiler issuer retains at most two emitted-generation entries,
using the existing complete source/graph/requirements/private-input/runtime-source/
retention-policy key unchanged. A source reversion may find its earlier generation;
every lookup still performs fresh discovery and input proof, and every returned
cached value receives the existing full parser/resolver/private-file validation.
New emission keeps the existing integrity-only validation after child preflight.
No validation result, graph discovery, selected authority or effect receipt is reused.
A failed build or validation removes that matching entry and preserves the failure;
there is no automatic rebuild retry. Close refuses new/late issue, joins accepted
build/validation calls and clears retained references. Two entries is a host storage
policy for the current and one prior generation, not a process RSS budget.

This enables no cross-issuer/cross-process reuse, partial artifact reuse, unchanged
query PID, or measured update speedup. Its native integration is pending the next
supplier window while an original replay owns the host. The M2 producer promise
now uses the real native reactive role; its previous HTTP label could not qualify
the native query path. Query closure/cwd and generation write-custody proof remain open.
### Query workflow observer prototype (not enabled or released)

A neutral minified dependency module reproduces a workflow callback's 17 unavailable module-scope names when an observing query reconstructs parent/child authoring declarations without provenance. The query callback factory now supports removing exact captured workflow roots before dependency traversal and accepting an injected read-only facade. A causal control that traverses the replaced parent restores the same 17-name failure.

This is component work only: the existing early attachment refusal remains, public query registration does not issue observer graph bindings, query callers are not connected to worker admission, and an explicit prototype graph binding refuses before gateway emission. Nominal workflow application-lineage checks reject foreign same-name handles. The read-only facade checks admission time, active invocation, cancellation and deadline; it contains no dispatch/cancel operations. Only explicitly tagged advisory bindings use reset-only snapshots and reject subscriptions before limiter acquisition; ordinary query timeout and execution behavior is unchanged. The maintained source successor adds an unissued GET-only receiver branch for exact compiler query grants. Ordinary callers retain their dispatch/cancel map; query grants never enter it. The receiver verifies signed references, requires the original start caller to remain selected, binds the same identity/context owner, and checks both current query and workflow authority. A real emitted receiver region over loopback HTTP, maintained caller authentication, envelope codecs and the canonical authority service covers mutation refusal, foreign ownership, tampering, anonymous denial and role revocation; Hatchet/provider observation remains inert. The Local transport accepts only issued loopback origins, refuses redirects, preserves anonymous denial and bounds bytes/deadline. The invocation scope retires captured facades and re-proves admission time on every observation. Authoring/emitter enablement, native credential/phase integration, full emitted-entry qualification and real provider/original intake are still pending. The early refusal remains; no original Ready or functional query observation support is claimed.

Worker registration observations now identify the closed worker kind (`workflowWorker`) and its declaration families (`task`, `signal-task`, `workflow`, `saga`) without adding configuration values or provider identifiers. A neutral Node-process test executes the emitted no-caller registration startup with the real maintained helper and pinned SDK Worker over inert REST observations; removing the import reproduces the exact ReferenceError before Ready. This startup-segment control supplements the separately recorded full API-owned no-caller live qualification; it does not launch a full engine or qualify an original journey. These fields are on a source successor, not in the released adc32ccf artifacts.

Parsed Local JavaScript entries now apply the known worker-registration binding check to captured `syntax-and-bytes` entries and CommonJS as well as full ESM validation. Captured code is never evaluated by this check. Integrity-only `bytes-only` replay still verifies the already-validated bytes and does not repeat parsing. This is a follow-up source change; the released adc32ccf tuple remains the reviewed correction for generated workers, and does not contain this extension.

Direct snapshot-query workflow attachment calls and called method aliases now refuse during query dependency capture with `APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED`, before graph publication or runtime bundling. They have no selected workflow observation projection; replaying workflow authoring declarations is unsupported. Authenticated typed HTTP handlers already lower the selected workflow attach/observe handle. This is an early refusal, not query observation support or proof an original journey reaches Ready. Uncalled attachment aliases and callback-local shadows are excluded. This lexical guard is partial: computed/optional attachment calls, renamed or dotted namespace bindings, indirect closure calls, and mixed nested shadow scopes are not fully covered.

Task handlers now inject captured child-workflow aliases into their generated callback factories, including nested aliases. The factory regression executes direct and nested aliases. Native qualification proves no-caller worker Ready and the unchanged root dispatch. A separate opt-in parent-to-child live probe exposed a legacy Hatchet context adapter failure (`spawnChild is not a function`), which remains open; no child-dispatch or rebuilt-web closure resolution is claimed.

### Local worker registration binding correction

The 2ce6199d development prerelease is withdrawn. Its Local registration call
was unconditional for nonempty workers, but its import was conditional on gateway
callers. Task, signal-task, workflow, saga and mixed workers without callers could
exit before Ready. The helper now belongs to the common runtime import under the
same condition as the call. Local emitter checks generated source before building
and emitted bytes before artifact finalization; native ESM preflight also refuses
a free reference to this supplier-owned binding with
LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING. Bound imports/declarations,
lexical shadows and property/string mentions remain distinct. This check covers
the known registration binding, not every free identifier, dynamic code or runtime
initialization in arbitrary dependencies. Readiness authority/deadlines unchanged.
A corrected cohort requires independent review and rebuilding captured artifacts.

### Local worker registration intake limits (development successor)

Generated Local workers now bound the SDK readiness wait to 30 seconds and the
positive registration confirmation to 20 seconds (previously 60 plus 60).
This pair consumes at most 50 seconds after worker creation, leaving 70 seconds
inside a usual 120-second process startup ceiling for earlier work and reporting.
Earlier credential/catalog/worker initialization is not bounded by this pair;
a smaller configured host startup deadline or delayed parent can still expire
first. Kubernetes keeps its existing 60-second SDK wait without this Local gate.

Owner workflow observation accepts a raw provider UUID only. Signed gateway run
references are not accepted, decoded or opened. A future resolver must verify the
reference with the genuine issuing gateway authority, purpose, selected binding
and active lifetime before deriving a provider id; parsing an unverified token
is not supported. The current diagnostic may therefore require a provider UUID
already held by the owner. Registration proves provider action/heartbeat records,
not a connected dispatch stream or the cause of an original pending child.

M2 output placement remains default-off and query/original unchanged-PID reuse
is unqualified. The unconditional currentness helper only visits pins captured
for the genuine workload object; an unpinned/default-off object performs no I/O.
No full-suite baseline is claimed for this successor; receipts name scoped tests.
The canonical builder is silent on success, so its new receipt explicitly records
command start, source head/tree, successful exit and generated-package provenance.

### Hatchet diagnostic follow-up (fold into next production slice)

The development confirmation policy also delays terminalization of bad credentials,
unknown errors and session-identity mismatches to the continuous uncertainty
ceiling (roughly sixty seconds rather than one immediate failed check). These
samples cannot authorize repair and API serving Ready/endpoints are withheld.
Confirmed transient outages use global fenced reconciliation; repeated repair
cycles currently have no independent cap. These are accepted development limits.

Real postgres.js over owned loopback sockets now qualifies ErrorResponse decoding
for authentication SQLSTATE 28P01, cancellation SQLSTATE 57014 and a TCP reset.
The wire server is synthetic: this proves driver error shapes, not PostgreSQL
statement execution, live Hatchet readiness, the executor observation seam or a
first-dispatch/root-cause fix. No new pack is issued for this test/doc follow-up.

### Confirm passive Hatchet operational-database outages (successor candidate)

A failed operational SQL probe now retains a source-owned diagnostic: selected
implementation id, providers/operational-database phase, session-identity check,
elapsed time, a digest of the complete selected member identity, and a closed transport class or validated PostgreSQL SQLSTATE.
Exception messages, SQL text, endpoints and credentials are not projected.
The query uses a two-second PostgreSQL statement timeout alongside the existing
two-second connect timeout and one-second close budget. A five-second elapsed
observation limit distinguishes timely failures from overdue evidence; it is not
an independent interrupt of a blocked parent event loop.

After exact retained container/key custody is re-proven running, transient socket
failures, timeouts and PostgreSQL connection/resource/shutdown classes use the
existing three-sample, ten-second passive confirmation policy. During confirmation
serving Ready/endpoints are withheld. A healthy check clears the episode without
restarting the root. Overdue, absent, unknown or non-transient database evidence
cannot authorize repair; the existing continuous sixty-second uncertainty ceiling
still ends the owning lifetime. Proven owned container stops remain immediately
recoverable, and custody/currentness failures remain terminal. Confirmed outages
attempt only the existing same-lifetime reconciliation, with all its checks intact.
This does not grant stopped-root adoption, targeted repair or automatic reopening
of a terminated lifetime. Other provider database checks are not changed here.

The Hatchet readiness sources were identical in add8145b and 6e91d4d8. The earlier
monitor did not recognize the operational-database refusal as a confirmable outage,
so a single failed check escaped and ended the lifetime. This source change does
not establish why the original database connection failed during a retention call.

### Bound continuous passive readiness uncertainty (successor candidate)

A continuous unready observation episode now has a 60-second monotonic host
ceiling, twice the existing maximum sampling-gap interval. Overdue probes, missing
frontiers, changed frontiers and sampling gaps cannot restart that episode.
Healthy observations and a successful new Ready clear it. At the next completed
monitor iteration at or beyond the ceiling, insufficient outage evidence ends the
API lifetime with `LOCAL_APPLICATION_READINESS_OBSERVATION_CEILING_EXCEEDED`.
This does not authorize repair, infer health or launch a replacement. Existing
owning finalizers still enforce currentness/custody and join teardown; unknown
cleanup remains a failure. This explicitly includes a **slow but alive** service
that answers HTTP 200 only after each readiness deadline for the entire episode.
Late responses cannot establish timely Ready. Ending this lifetime does not
launch an automatic replacement. Await the owning controller's `close()` and
inspect the named failure/cleanup result; preserve retained data. This slice
provides no generic post-Ready failed-lifetime restart/adoption grant. The separate
`readmitFailedInitialApplication()` route is limited to qualified failed INITIAL
roots and does not authorize restarting this post-Ready failure. This is an
accepted development-prerelease availability limit; stable qualification remains
open. Frozen recovery observations expose `exhausted`,
`unreadyElapsedMs` and `ceilingMs` after failure and close.

Proven process exit and other approved provider outages retain immediate recovery;
the successor Hatchet database policy above is the exception.
Three timely same-frontier HTTP failures over ten seconds still authorize the
existing repair path. Probe/lease budgets and initial startup are unchanged.
The ceiling is checked by the serialized monitor, not an independent interrupt:
it does not bound a hung check, currentness operation or teardown. The original
readiness failure cause and targeted process repair remain unqualified.

### Confirm passive HTTP outages before repair (development intake candidate)

A single passive HTTP failure no longer immediately reapplies the whole Local
root. The owning controller requires three same-frontier failures spanning ten
seconds; healthy samples and discontinuities reset the window. Overdue pre-probe
or late-200 observations do not authorize child repair. Known owned process exit
and existing approved provider failures retain immediate fenced recovery.

During confirmation, public live results are blocked/unavailable and omit
endpoints; the durable lifecycle revision may still say ready. Probe/lease budgets,
authentication and initial startup remain unchanged. Targeted repair and the
original authority failure cause remain unqualified. The actual controller and
real emitted-authority child tests pass: a short privileged-call stall withholds
serving readiness without repair, while sustained same-frontier failure crosses
the policy window. The fixture injects the stall and does not prove the original
retention call caused its failed probe. Independent frozen review is required.

### Passive process readiness frontier (development intake candidate)

Recovery observations now retain a closed probe index, step, outcome, HTTP status,
deadline and per-stage elapsed times. This distinguishes a late healthy response,
an expired pre-request currentness wait, HTTP unready and transport unavailability.
No raw URL, token, body or exception text is added. Probe budgets remain unchanged;
the confirmation policy above now gates whole-root repair. The actual controller
projection and real emitted authority/probe path pass independently; the real-child
fixture does not run a complete application executor, SQL or Docker. The original
authority failure cause remains unestablished.

### Compiler independent in-flight probe age fence (successor source candidate)

Every memory probe now has an independent 750 ms age fence, including the first
probe and later probes with no prior unavailable result. A missing callback or a
result received after that age refuses with `probe-age-bound`; it never sends
Ready or final ACK. The existing 250 ms transport timeout, three-sample/750 ms
consecutive unavailable window and RSS ceiling remain unchanged. The fence is a
scheduled soft bound, not an OS memory cap. Original failure attribution remains
open. Exact-head emitted Worker tests cover a missing first/later callback, high
RSS after an unavailable sample, and retirement of an owned surviving descendant.
Removing the first-probe timer fails the regression; restoring it passes. The
released 9c1d0ff9 tuple is unchanged until this successor is independently reviewed.

### Compiler memory-observation refusal and bounded gap recovery (source candidate)

Unavailable memory observations now retain a closed failing check (probe spawn,
timeout, buffer, exit/signal, output/row format, own-row absence or watchdog
protocol/active-build bound) and numeric gap/sample/build counters. Raw ps output,
commands, paths, messages and stderr are never copied. Legacy numeric diagnostics
remain readable; an unavailable `observedBytes: 0` still means no observation.

The supplier policy permits at most three consecutive unavailable probes or
750 ms from the first unavailable probe attempt, within the existing 250 ms
cadence/probe timeout. After the first unavailable result, the independent window
timer remains active while a later probe is pending. A first probe that never
calls back is bounded only by the probe timeout and overall lifetime deadline;
the successor source candidate above adds the independent age fence; it is not
in the released 9c1d0ff9 tuple. A valid success resets the
consecutive-gap window. No Ready or final ACK is sent until a fresh valid in-budget sample;
late success after the window refuses. Measured over-budget RSS, invalid messages
and active-registry overflow still terminate immediately. Deadlines, memory/heap
ceilings, own-group signal scope and source/currentness proofs are unchanged.
Sampled RSS remains a soft sampled fence, not an instantaneous OS cap.

Build-finished events now pair every start even beyond the 256 passive-row cap.
The cap and active-registry bound are retained. This fixes a neutral reproducible
bookkeeping defect; the original unavailable check is still unknown, and the
watchdog/entry/observer source files were unchanged between f6 and386 cohorts.

### Failed recovery observation compatibility and coverage (386429aa prerelease)

The native controller exports `ApiLocalNativeRecoveryObservation` with required
`state: 'active' | 'failed'` and adds `controller.recoveryObservation()`; structural
controller mocks and constructed observation DTOs must include the new members.
An undefined observation means no active or frozen snapshot exists, never that
nothing failed. Failures before the first Ready, between monitor ticks or outside
the owning callback can have no snapshot. Consumers should poll and persist these
process-local diagnostics: API process exit loses them. The first trigger remains
an observation to correlate, not proof of the original application failure cause.

Automatic recovery observations now freeze the first trigger and current phase when
reconciliation fails. `controller.recoveryObservation()` reads that bounded snapshot
after failure or close without a claim, probe or state write; it is diagnostic only.
Stored `status()` still refuses unresolved authority. Successful Ready and explicit
source updates clear the active trigger. No original trigger/cause is established.

### Automatic Local recovery trigger (source candidate)

After Ready, the API-owned one-second monitor checks the same admitted root.
Only the existing six exact dependency/readiness outage codes enter automatic
reconciliation; ownership/currentness/unknown failures remain fatal. Status while
updating now keeps `recoveryObservation.trigger`: passive-monitor origin, closed
code, observation time/elapsed and the original workload/check frontier before
reconcile changes the active phase. No exception message or URL is copied.

Without an explicit source update, only that monitored readiness failure calls
the Ready-to-updating reconciliation transition. A retention-policy/domain
operation has no direct transition call; its health effects may be detected by
this monitor. This source explanation does not identify the original trigger.
Health budgets, complete-root recovery, signals and currentness checks are unchanged.

### API-parent recovery timing observations (source candidate)

Native Local recovery status can include `parentRuntime`: a bounded numeric
snapshot of the configured root's parent-loop delay, CPU/ELU deltas and fixed
compile/plan/apply/currentness phases. Alchemy destroy phases are separate.
Operational-state decode, credential scans, encoding and atomic JSON roundtrips
have count/total/max duration counters. No values, paths, messages or model data
are included. A failing stack phase carries its snapshot in the existing failure
diagnostic. Terminal-only failures also retain a closed snapshot after scoped
finalizers; an earlier bounded-tree phase snapshot wins. The exact error, origin
groups and effect order are preserved. The DTO explicitly identifies its
configured-root-lifetime scope.

The histogram runs at 20 ms resolution during the configured root lifetime and
is disabled after scoped finalizers. Samples arrive only after the loop resumes:
`not-sampled` is not proof of a responsive loop. Phase CPU/ELU can include unrelated
work on the same parent. Queue waits and code outside the configured stack phases
are not individually attributed. This is observation, not an original-service
root-cause or recovery qualification, and changes no deadline, signal or lease.

A terminal group probe now names `present` versus `denied` separately from the
historical denial count/cause. A live final group after an earlier EPERM remains
refused; only kernel negative-group ESRCH can establish absence.

### Stable recursive schema identity and graph reproof classes (source candidate)

ArkType-generated recursive definitions now use deterministic local reference
names rather than allocation counters, restricted to IDs in the actual ArkType
reference registry. Reference targets, pointer tails, validation constraints,
root IDs, annotation literals and nested resource scopes are preserved. Authored
JSON Schema and non-generated definition names are unchanged. Generated schema
bytes and their graph/catalog digests change; rebuild captured web artifacts with
the matched cohort. This does not qualify retained-data migration or restart.

A compiler-child graph mismatch retains its existing refusal code and can add
closed member-kind/path-class labels. Private bounded class hashes are captured
at original parent discovery, before execution graph materialization, and bound
to that graph digest. Only labels cross the refusal channel. Whole graph equality
remains the acceptance gate; incomplete diagnostic metadata never accepts a
mismatch. The first class uses a fixed vocabulary order, not a raw leaf ordering.

The SDK defect and real neutral graph drift are reproduced; the repaired schema
and built neutral graphs are stable. A graph-only original-source comparison with
an explicit empty configuration envelope matched, so the historical development42
cause is not established. Its retained pair or exact non-secret input envelope is
still required. No original admission, HTTP/RLS, performance or journey credit.

### Standalone query anonymous authoring (source candidate)

Standalone `application.query(...)` now forwards the existing query-only
`.public({ anonymous: true })` classification and updates composition replay.
Logical IDs, handlers and authorizers are preserved. Defaults and `.public()`
remain authenticated; policy, canonical admission and data access checks still
apply. Neutral authoring and emitted-admission tests pass; exact packed consumer intake remains pending.

### Detached native admission diagnostics

The native API no longer awaits diagnostic Worker startup or final flush in its
admission/claim queue. It captures the terminal numeric observation, requests
closure in the background, and returns the currently observed persistence status
(which may be active/unflushed or absent if construction failed). This is not a
flush receipt. Diagnostic Worker/timer references are detached from process
liveness; process death can still leave the previous cumulative snapshot.
Direct diagnostic callers retain the explicitly awaited startup/close interface.
The boot flag is stored before its ready message. Authority and cleanup rules,
compiler host policy and operation lease TTL are unchanged.

### Closed application-process custody observations

An EPERM during retirement now names group probe versus signal send and adds
bounded exact-group PID/PGID/UID and live/zombie observations. These fields grant
no cleanup authority: empty rows and an absent leader never replace the required
group-absence proof. The original error, deadlines and signal behavior remain.
Retirement barrier rejection is immediately handled but remains rejected for
future configuration/start waits, including an interrupted scoped observer.

Neutral real-child recovery, orphan-descendant drain and forced shutdown pass at
`df2ad767`, `8e860918` and `118e7349`; no source regression or actual macOS EPERM
cause is established. Original recovery remains unqualified pending replay.

### Native admission diagnostic writer isolation

Numeric admission snapshots are now persisted by a fixed supplier Worker with
its own filesystem deadlines, preserving owner-only files, bounded history and
permanent retention slots. Caller-side IPC coalesces to one in-flight and one
latest packet, recording dropped history while preserving the final cumulative
sequence. Worker output never enters application logs. Close has a one-second
caller wait; unavailable diagnostics do not change the admission outcome.

The blocked-event-loop mechanism has a neutral real-child regression. The original
consumer sink timeout and admission time/memory targets still require a consumer
replay; process death or slow disk may still leave the previous snapshot.

## Native compiler-process emission (unreleased, source checkpoint)

API-native TypeKro artifact emission now runs in one supplier-owned Node22+
process on macOS/Linux. The API retains selected source/plan/credential origins,
workload lowering and execution authority. The child returns only bounded file
and emission-reference metadata; the parent re-proves actual manifest/artifact
bytes, captured inventory and original private bindings before issuing workloads.
No JSON proof flags or cloned workload contributions grant authority.

`localRuntimeCompilerHostPolicy: {heapMiB, timeoutMs}` is an immutable privileged
constructor option, captured before writes at both native entry points. Defaults
are 4096 MiB V8 old space, 8192 MiB sampled own-group RSS and 3600000 ms including queue wait. These independent
host containment defaults are not a total RSS/native-helper cap or a performance
promise. Missing scope, failure, timeout, malformed IPC and unconfirmed process
group retirement refuse; there is no in-process emission fallback. Existing
per-member parser policy and cached-generation validation remain in the parent.

The child shares one genuine authored discovery evaluation between selected
source verification and emission, then rebuilds/hash-checks discovery bytes
without evaluating them to reject imported-source drift. Child phase memory and
up to256 bundle timing rows are recorded separately from parent memory. A row
with multiple esbuild entrypoints has shared inclusive cost; path digests permit
manifest correlation without exposing source paths or workload names. Diagnostic
latest snapshots now allow128KiB, with unchanged512KiB history and eight permanent
slots (newly owned payload bounded at6MiB/root). Larger original-graph admission,
child heap headroom, runtime/authority behavior and target performance still need
controlled qualification and original intake. Final lowering and launch comparison proofs remain parent-owned. No journey advancement is claimed.

## Native admission diagnostic storage cap (unreleased)

Each private root has eight permanent observation slots. Existing entries and
failed reservations consume capacity; concurrent new writers cannot overbook.
No diagnostic directory is deleted or reused. At capacity, diagnostics report
`retention-cap` while admission continues. Newly owned payload growth is bounded;
pre-existing foreign data and concurrently running older binaries remain outside
that guarantee. Full-mode child-heap measurement and original phase attribution
remain evidence obligations, not claims of fixing the admission target.

## Native admission cost successor (unreleased)

Cold native output retains a final streaming byte/private-file check without a
second parser pass; cached replay still parses and resolves imports. Tampering
refuses without repair. CLI and native use one unchanged parser core.

Native constructors capture `localRuntimePreflightHostPolicy` (heapMiB/timeoutMs)
with the existing 2048 MiB/60s defaults. This is host policy, not an HTTP field,
application configuration or memory-target claim. V8 old-space does not cap RSS.
Numeric admission observations are persisted incrementally as private atomic
latest snapshots plus bounded history, with diagnostic-only I/O budgets. They
confer no authority and may lag synchronous phase starts before a fatal abort.

This removes redundant validator work and supports attribution of the remaining
compile/emission cost. Whole-admission root cause remains unqualified; no heap-abort closure,
performance-target achievement or journey advancement is claimed.

## Native admission cost observations (unreleased)

Native `admit()` returns bounded numeric phase/memory diagnostics, and the controller offers a passive `admissionObservation()` getter while the operation is pending. It does not reissue source or inspect state. Bundling, preflight, inventory, lowering and issuer cache decisions are observed without changing compiler arguments, results, authority or digests. Durations are inclusive and memory is boundary-sampled/process-wide, not allocation attribution. Native compilation and cache replay now isolate JavaScript parsing/resolution in serial fresh Node processes with2GiB V8 old space,60s/member, nonce/descriptor-bound results and joined helper-group retirement. Complete assets remain bounded64KiB streaming hashes. Node22+ on macOS/Linux is the qualified host class; Bun/Windows refuse before runtime compilation creates output. CLI validation outside the native scope is unchanged. The pinned85-file902MB corpus passed85/85, with driverRSS under50MiB; no full original admission success, CPU speedup or cross-controller memoization is claimed.

## Compilation-scoped captured validation metadata (unreleased)

Native Local compilation now owns captured-member validation metadata in a separate async scope. Successful compilation transfers the complete descriptor inventory to the existing workload cache; failed or completed scopes clear unconsumed entries and refuse late writes. Parallel and nested compilations cannot take each other's metadata. CLI emission retains no unowned handoff. Launch comparison proofs now capture source/layout files serially instead of preloading HTTP sources concurrently. Their ordered results and nominal authority are unchanged; a first refusal precedes later reads. Byte, parser, resolver and cache-replay checks are unchanged. This fixes descriptor retention, not a measured original admission heap cause. The native parser-process boundary is separate from this metadata cleanup.

## Local ESM loader feature detection and transport hardening

Captured and generated ESM preflight now marks lexically free loader globals and folds only analysis copies after replacing genuine `typeof` probes with their absent ESM result. Safe short-circuit, ternary and UMD feature detection qualify without modifying captured bytes. Free `module`/`exports` reads are marked before dropping optimization and preserved through lexical marker substitution; analysis-only call guards retain default-parameter effects of called empty functions. Discarded-result shapes now retain their failure evidence. Additional loader globals (`require`, `__dirname`, `__filename`) refuse at module initialization; functions, constructors, callbacks and instance initializers invoked during or after initialization remain unqualified. Authored pure annotations cannot erase unsafe accesses. Parsing uses explicit ESM grammar. No application or dependency code executes in production preflight.

The differential fixture parses and executes the same neutral bytes under Node 22, comparing runtime behavior with preflight. It includes the public guarded alias-chain repro and unsafe controls. Older held captured members receive syntax/hash checks only, never execution. Current original captured output and other applications remain replay gates; this is not a complete JavaScript call-graph or dependency-closure proof. The preflight remains fail-closed for proven unsafe accesses; broad advisory acceptance is not enabled.

Local lakehouse forwarding now accepts only literal `127.0.0.1` or `::1` endpoints with no URL credentials before starting the broker consumer. Compiler-issued endpoints remain required. Transport uses `redirect: 'error'`, so no redirected request replays the envelope. Existing single-publication/fanout limits and original rebuild/replay requirements remain.

## Native Local lakehouse dataset ownership

For a DuckDB dataset in a graph with one genuine managed ApplicationHost, the host is the single dataset owner for publication and query. Local broker publishers now forward the original validated event envelope to that exact host's existing internal lakehouse endpoint and acknowledge only after its accepted snapshot receipt. They no longer construct a second DuckDB runtime, run the transform, or acquire a dataset lease. The existing internal-operation credential and canonical runtime endpoint are explicit target-specific readers; missing delivery refuses before start. The publisher has a startup-ready dependency on the host. No endpoint, credential or read-only attachment is inferred.

Graphs without a managed host retain the standalone publisher owner. Kubernetes/AWS publisher execution remains unchanged. The host's existing event-contract fanout and source-frontier idempotence remain unchanged; per-publication caller isolation and multi-publication fanout are not newly qualified. The sender uses host policy of a 30-second transport attempt and a 64 KiB accepted-receipt ceiling; broker retries retain their existing policy. Shutdown aborts pending transport and joins the consumer.

New generated hosts carry the declared publication retention limits and close their DuckDB runtimes and resolvers. Captured web artifacts must be rebuilt to gain those host changes; their existing internal event endpoint can receive the compatible forwarded envelope. The single-owner lease guard remains enforced. Its fixed APPLIK8S_DUCKDB_LAKEHOUSE_LEASE_HELD code is now a closed child diagnostic and public per-workload startup field, without admitting arbitrary runtime codes or paths.

Neutral evidence executes the full generated host module through real HTTP and DuckDB, publication/query, duplicate-frontier idempotence, preserved lease refusal, joined close and retained-data reopening. Publisher transport and ordering tests use inert NATS; full native API lifecycle, the captured original artifact and live broker intake remain the consumer replay gates.

Fetch gateways now apply the existing compiler-owned canonical evidence audience option, matching generated HTTP/query admission. The audience is the compiled application name; the legacy canonical-principal branch and context-digest behavior are unchanged. Protected-resource separation remains in the selected verifier. A neutral emitted-function regression rejects a token verified against a different resource context, wrong audience/scope, revocation and expiry before canonical admission or capability observations. No grant or scope-to-role mapping is added.

Generated HTTP runtimes now use the existing framework-owned identity-evidence audience projection to bind verified provider facts to the exact compiled application audience. OAuth protected-resource URI verification remains in the selected provider; evidence is not mutated, foreign resource/scope/revoked tokens still refuse before canonical admission, other application audiences still deny, and operation grants remain required. This matches the existing query-gateway projection to its compiled gateway identity. Providers returning canonical principals keep their existing audience semantics. No public option, implicit grant, request-derived audience or scope-to-role mapping is added. Rebuild captured HTTP/web artifacts to receive this fix.

Local search projection workers now register their selected database and cursor-secret readers in the same names-only required-environment manifest as query gateways. Cloud source/projection behavior is unchanged; the shared Search runtime profile-selection reader and unregistered readers in other emitter families remain open. Local source quoting changes the generated digest; admission still validates the manifest before process start. This does not qualify live Search readiness or fix the administration receiver stall.

## Closed startup observations on readiness failures (unreleased successor)

Source-registered readiness failures now carry a public `startup` observation with the last allowlisted phase, observation times, diagnostic transport (`node-preload` or `direct-runtime`) and validated framed-stderr header metadata only: observed/not-observed/unavailable, class, PostgreSQL-class SQLSTATE and numeric coordinates. No message, stack, source text, URL, path, principal, token or environment value is forwarded. Full-value Secret redaction still applies to the header; masked fields are not reconstructed. Late validated packets refresh the source-owned diagnostic before a later aggregate summary; raw error identities, probes, deadlines, signals and teardown are unchanged.

Observation failures are isolated from output delivery and the original readiness cause. A real direct Bun child regression checks unavailable transport, observed stdout, no fabricated phases and joined teardown, including a throwing observation sink. This adds visibility, not a pre-listener repair. The production preload still runs only for supported matching Node launches. `direct-runtime` explicitly reports that no framed observer was installed; it cannot recover a Bun exception or invent a missing phase. A successful neutral relative-static-preload experiment on Bun1.3.10/1.3.13/1.4.2 is feasibility evidence only: owned preload lifecycle, argv/environment invariance and production-provider qualification remain open. An alive child without a listener remains an unknown constructor/database/search/CPU wait until a supported observation identifies it.

## Failed-initial custody review dispositions

A refused currentness check after intent and before spawn deliberately leaves the intent unresolved: writing `no-spawn` under lost/uncertain authority is unsupported. A real public-controller regression confirms no child spawn and no observation/completed-stop output in this window. Future confirmation must require the distinct failed-initial observation and revalidate its original pointers/physical state; the older `completedTeardown` result for non-fresh/delete-policy paths is not a substitute. Historical observation absence remains a requirement for that future consumer, not an implemented new API gate.

## Required-reader registry follow-up

Native Local processor manifests now follow the actual registered-reader set, including the unconditional selected stream database reader on processors without schedules. Local worker source generation requires its emitter-owned registry explicitly and refuses `LOCAL_WORKFLOW_REQUIRED_READER_REGISTRY_MISSING` when omitted; Kubernetes/AWS source generation keeps its existing default and reads. The public worker emitter already supplies the registry. The earlier Local query/SignalStore registration changes source quoting to JSON double quotes, so those emitted bytes/digests change even where runtime behavior is identical.

Coverage remains partial. Search projection workers are reachable from the Local reactive emitter and their separate cursor/database reads are not registered by this slice; this is an open family, not a proven non-Local branch. Saga, workflow gateway/internal, AI/structured-generation and projection/object-storage readers also remain open. No complete declared-versus-issued sweep or original consumer startup success is claimed.

## Typed HTTP route-admission denial diagnostics

Generated typed HTTP servers now report an owning diagnostic with phase `http-route-admission`, a closed authorization denial code, bounded sanitized static server/route/operation identities and the boolean application-policy result. Unknown codes become `AUTHORIZATION_DENIAL_UNCLASSIFIED`. No denial message, principal, roles, grant, token, request input, context, target or idempotency key is logged. A logger failure cannot replace the existing public `403 authorization_denied`.

The route's own canonical HTTP operation is checked even when it has no direct operation bindings and delegates only to a workflow. Its successful receipt then enters the existing signed workflow admission; gateway caller authentication and any grant-classified workflow-start check remain separate. This diagnostic identifies route admission only. Gateway/durable-operation denials retain their existing classifications; no route/workflow grant is inferred or widened. Captured older web artifacts require rebuilding to acquire this field. The neutral test executes the complete unmodified emitted route function with inert identity/authority services and proves denial before handler construction, plus an allowed-handler control; it is not original application or live PostgreSQL authority evidence.

## Future failed-initial Local root custody observations

The owning Local root now records each initial child intent before spawn, its actual PID after the provider has registered the release finalizer, and joined close after the existing process-group retirement completes. An initial failed operation with a fresh empty Alchemy root may persist a separate private observation only after freezing the exact attempt inventory, joining every started child (or proving actual no-spawn), revalidating the original revision-2 API frontier and native Ready reference, and completing the existing settled retain-only container/network/volume/backing observations. A held close, unresolved intent, extra/missing/changed row, substituted PID, changed authority, uncertain physical row or changed retained volume withholds it. Initial attempt count (4096) and evidence size (1 MiB) are private host safety policies independent of application semantics.

This observation does not mark the API stopped or Ready, clear a pending outcome, grant a new signal/destruction action, or enable retirement confirmation, retained-name admission or stopped-root/crash adoption. Failed-initial siblings now join through their original process-provider stop handles before physical completion; the existing process-group, close, currentness and exact-ID physical fences remain authoritative. A previously successful generation and later recovery are outside the initial ledger; historical failed roots cannot acquire these original receipts retroactively. The neutral public-controller regression uses two actual Node children, real Alchemy/SQLite and inert Docker/SQL boundaries; it proves joined process custody and retained data, not live Docker qualification or an original consumer cleanup route.

## Selected Local workflow SignalStore reader

The workflow emitter now registers `APPLIK8S_SIGNAL_DATABASE_URL` only when the selected contract declares SignalStore effects, then carries that names-only requirement through workflow bundle decoding. Native delivery still uses the existing exact emitted signal database slot and consumer scope; removing that delivery refuses before issuance. No alias or database authority is inferred. No-signal workers and Kubernetes/AWS outputs receive no SignalStore requirement. Other workflow gateway, Saga, AI, job/schedule and SDK readers remain outside this registration slice.

## Selected Local query-reader admission manifest

Local query gateways now register their owning cursor/context readers and selected relational database declarations during source generation. The emitted names-only manifest survives public composition compilation and native inventory decoding. Missing cursor/context delivery refuses before process issuance with a workload and variable; omitted database membership is already refused by the earlier provider-lowering gate. No connection alias, credential, runtime read, authority or environment default is added. Kubernetes/AWS source branches retain their existing reads and do not acquire a Local reader manifest.

Coverage remains compiler-registered readers. Query actor/search/signal/private-provider readers, other workflow/SDK internals and captured web bytes are outside this slice; it is not a complete gateway or whole-application required-environment inventory. Planned name delivery is checked before issuance; actual capability/value resolution remains the Root pre-spawn boundary.

## Native Local emitted entrypoint qualification

Current native process entries target Node 22 ESM. CommonJS dependencies may be bundled behind lexical wrappers; standalone CommonJS entrypoints and literal `bun:*` imports are outside this contract and refuse. Choosing Bun as the process runner does not choose a Bun-specific artifact format. The native external resolver consults the defining importer and the explicitly configured compiler/cwd `nodePaths`. Canonical installed paths enter Local emitted bytes and their digest, so cross-host/install-location byte reproducibility and moved-artifact adoption are unsupported; recompile through the owning API on the destination host. Node container-only migration participants are intentionally outside this Bun-native normalization slice.

Local lakehouse publishers now anchor their selected DuckDB native imports to canonical installed package entries resolved from the defining runtime importer. An API output root outside `node_modules` no longer substitutes its own lookup ancestry. This is a host-bound installed dependency route, not a portable copy or native ABI receipt. Cloud publishers retain their existing dependency selection. Real emitted publisher children on the qualified Node and Bun host load the native dependency before the deliberate missing-health-port refusal; no publication, NATS connection or storage effect is claimed.

Source-owned generated ESM process bundles replace free `module`/`exports` feature probes with their absent ESM values. Genuine lexically bound CommonJS wrapper parameters and exports remain intact. The policy is shared across agent, host, HTTP, MCP, workflow, processor, reactive, job and managed-model emitters, including portable bundles produced by those emitters. Captured web bytes are validated without rewriting them.

Before native workload issuance, the digest-verified inventory parses each generated process entry and resolves its literal external imports from the emitted entry. Unavailable imports and free CommonJS globals refuse with a sanitized workload and specifier. Compiler-owned cache replay repeats the check. No application, dependency module, getter, database or network code executes during this check. The guard covers literal imports and the known ESM/CommonJS format class; computed imports, transitive native payload/ABI compatibility and initialization effects remain runtime qualification gates. Operators without a native process declaration are outside this guard.

Consumer request-frontier diagnostics in the same successor preserve the original error and effect/currentness behavior. There is no original consumer replay evidence for these diagnostics yet.

## Managed Local physical domains

Native Local readiness now retries the verified Bun `ConnectionRefused` transport code while an owned child binds. Unknown errors still reject; readiness deadlines and currentness/identity fences are unchanged. A real Bun parent/child regression proves refused probes, listener-bound success, expired-deadline refusal and exact currentness failure.

Native issuer-derived JetStream, S3 and Hatchet names/ports now bind the captured explicit private artifact root and operation identity as well as the unchanged logical implementation ID. Separate fresh roots can use the same authored `.identified()` declarations without sharing managed physical names. Reissuance and source updates within one root retain the same tuple. Moving, renaming or copying a private root changes that domain; relocated retained restore is unsupported. Explicit PostgreSQL physical inputs are untouched. Existing old-domain resources are not adopted, renamed or removed; an existing operation selection from the earlier allocation scheme requires an explicit migration/new lifetime and remains fail-closed. Private root files and same-domain resources still refuse fresh admission, and deterministic ports may still collide.

## Public-controller recovery qualification

A neutral regression now drives `startApplication`, `status`, automatic exited-child replacement and `stopApplication` through the actual public controller. It proves a new child PID, healthy listener, unchanged API epoch, replacement-bound completed-stop receipt and retained volume. Docker/SQL and issuer branding are inert; the fixture has no v6 migration or captured web artifact. Original application recovery remains an independent acceptance gate.

## Explicit HTTP query POST binding

`app.http(name).postQuery(routeName, literalPath, query)` binds an existing genuine database-backed query or custom `Model.view` from the same application. The JSON body is the query input and the response is its validated value. It retains the original query handle, authorization, selected identity, declared reads and query budgets; it creates no HTTP mutation operation or idempotency identity. Ordinary `.post(...)` still requires `Idempotency-Key`. The existing native-selection GET alias and canonical snapshot/subscription envelopes are unchanged.

Read aliases use the query gateway HTTP byte policy (1 MiB input by default), not mutation rate/idempotency policy. Node bounds new POST aliases before buffering. Rebuild captured application-host/web artifacts so their method-aware forwarding table contains the alias. Canonical routes on inferred private receivers still require signed workload admission; the explicit alias admits only its exact method/path/query under the selected identity. Kubernetes-backed queries, copied/forged handles, foreign application lineage and handler callbacks are refused at this seam.

## Failed-operation retirement observation (foundation only)

After a fully applied native application generation fails, a successful joined retain-only teardown persists a separate private physical-retirement observation under its original claim. The exact primary failure still throws. Partial apply, failed teardown and lost authority cannot issue this observation; successful stop uses its existing path. This original evidence-only slice enabled no adoption. The bounded failed-initial re-admission successor described below supersedes that limitation only for its explicitly supported one-PostgreSQL case; stopped-root adoption and migration-outcome reset remain refused.

## Preserve startup diagnostics across release wrappers

Native executor failure groups also survive an application callback plus teardown refusal, initial-prefix cleanup refusal, and custody-observation plus destroy refusal. This changes diagnostic composition only; foreign resources and retained data retain the same custody gates.

Owned deployment-lease, native claim and controller-close boundaries preserve bounded diagnostic groups when they add release failures. Claim-keeper stop and store-close failures remain retirement origins; renewal remains operation authority. Primary selection is capped and skips explicitly retirement-phase observations, including retirement inside a body scope. Group names describe origin; source-registered phase describes the failure. Fresh scalar composition resets older groups on a reused Error; explicit owned reaggregation carries the immediately enclosed scalar failure. Raw cause identities and signalling, claims, cleanup and retry rules are unchanged. The public controller regression runs the actual dispatcher/operational lease/Alchemy root with a real503 child and an injected post-effect SQLite claim-release failure; Docker/SQL and compiler-issuer branding remain inert. No live EPERM or original replay success is claimed.

## Separate startup failure from scope retirement diagnostics

Public Local startup failures now retain bounded `primaryFailure`, `operationFailures`, and `retirementFailures` observations on the original thrown error/aggregate when it is extensible. The runtime captures its body failure before outer scope closure; parallel apply failures remain operations, rather than being labelled cleanup by array position. Process summaries come only from the owning provider and include its exact resource identity, closed code/phase, numeric PID/status/deadline and validated readiness observations. Arbitrary messages, stacks, URLs and child output stay outside these projections. Raw cause/error identities and falsy throws are preserved. Cleanup remains fail-closed; diagnostic presence is no custody or retirement-success proof.

## Retained capacity providers across complete root lifetimes

A new regression applies the real Image and Mount providers in a configured Alchemy root, destroys that root, releases its real SQLite lease, then reapplies under a new epoch and provider registry. Retained image identity and private receipt stay unchanged; mount/detach happen once per lifetime and no fresh image is generated on reapply. Only native disk custody is mocked. This qualifies provider wiring, not signed physical disk validation or public API stopped-root/crash adoption, whose admission gates remain closed.

## Local endpoint refusal identifies its receiver

The generated host's missing Local endpoint refusal keeps the canonical environment slot and now also names the selected receiver node, sanitized and bounded to one line. The mapping comes from the same emitted health/agent targets; it does not infer a connection or emit a URL or credential. A real generated-host regression proves refusal before listener startup. Legacy Local endpoint issuance and the full captured-health correspondence remain separate audit gaps.

## Complete Local root readiness after invocation ordering

A neutral real-Alchemy process regression proves an invocation endpoint may let its receiver start while the host is pending, but the complete compiled root does not finish applying until the host returns Ready. The test observes the host's 503, releases it to 200, and verifies both child processes join teardown. Provider infrastructure is inert; this is not original-app or restart qualification.

## Captured web host exported-model endpoint projection

Native Local compilation now carries the exact model-export list from its own discovery into the imported web host metadata pass. Vite already supplies that list when generating the captured gateway. Internal generated receivers serving exported model commands therefore receive the same canonical Local endpoint slot and readiness edge as the captured host expects. Captured server bytes, public routes, private provider configuration and credentials are unchanged; no service-DNS spelling or port is inferred.

The native environment explicitly issues `APPLIK8S_DEPLOYMENT_TARGET=local`. New gateway builds refuse a missing Local receiver slot with `LOCAL_RUNTIME_ENDPOINT_PROJECTION_MISSING` before starting to serve instead of using their declared service-DNS fallback. Existing captured gateway bytes can consume the corrected projection; rebuild to obtain the new missing-slot guard. Producer/captured-byte requirement manifests remain a separate correspondence follow-up.

## Local actor-host listener wait and universal process cycle guard

A Local workflow actor invocation now waits for the selected host's `/__applik8s/v1/healthz` liveness within its admitted task deadline and cancellation signal. It does not wait for aggregate dependency readiness. Only the read-only liveness GET is retried; the existing authenticated actor POST is dispatched exactly once and its errors remain unchanged. Authored handler retries may be zero: the listener wait does not rely on them. No startup edge or deadline extension is reintroduced.

Native process readiness cycles now refuse before workload issuance even when no WorkflowGateway exists. Caller cycles keep the existing workflow-specific diagnostic. Explicit unknown endpoint phases refuse at the legacy plan entry point as well as the native artifact gate. This qualifies real two-query receiver, agent/query/tool and public MCP receiver topology; missing processor/schedule endpoint declarations remain an audited follow-up, not fabricated coverage or an inferred connection.

## Local workflow actor endpoint registration order

Compiler-owned runtime endpoint references may specify `requiredAt: 'startup' | 'invocation'`; omission preserves startup-ready ordering and unknown values refuse. Local workflow actor-host endpoints now use invocation because registration does not contact the actor host. Their exact environment projection, receiver lookup, authenticated invocation, deadlines and errors remain unchanged. Query endpoints retain startup ordering, and a startup usage wins if the same endpoint is used in both phases.

The phase is preserved through public bundle serialization and digest-checked reading. Native and legacy Local ordering omit only invocation-phase edges. Workflow callers still wait for their gateway/worker, the worker still waits for admission authority/providers, all processes still gate complete application readiness, and genuine startup or mutual-caller cycles still refuse. This removes host -> HTTP workflow caller -> worker -> host registration cycles without allowing cycles generally. Kubernetes actor lowering is unchanged. Recompile old unphased bundles; configuration/plan identity changes, with no silent retained-state adoption. No live task/actor or original application readiness claim is made by the compiler regressions.

## Reject readiness success after the startup deadline

The owning process checks the clock after its currentness fence and completed HTTP/body retirement before accepting success. A 200 that finishes at or after the aggregate deadline is no longer accepted, and no additional check starts after expiry. The exact currentness failure still wins over a late response. This closes an inherited late-success edge; it does not extend any deadline, lease or retry policy.

## Remote host readiness transport observations

Generated ApplicationHost readiness reports a closed `probeFailureClass` for each failed remote receiver: `refused`, `timeout`, `dns`, `tls`, `reset`, `unreachable`, `invalid-target`, `request-aborted`, `unknown`, or `status`. It also reports the selected numeric port, readiness path, loopback/service-DNS/other host class and whether the selected origin came from the issued environment or the declared graph. No URL, host name, error message, raw transport code or credential is emitted. The owning process retains only those closed fields; unknown fields/values are discarded. This requires rebuilding captured web artifacts; old bodies remain readable without fabricated classifications.

The parent HTTP readiness probe now allows 1.5 seconds, so the generated host's existing one-second remote check can finish and report its result. Previously a healthy 650 ms receiver could be canceled by the parent's 500 ms cutoff. Every attempt is still clipped to the existing startup deadline; startup deadlines, lease TTL, dependency ordering, authentication and the HTTP-status/currentness readiness decision are unchanged. The per-attempt bound applies uniformly to process kinds as an internal host probe policy.

Generated reactive gateway `/ready` is handled before request authentication; a 401 from a receiver remains an explicit HTTP `status` observation, not a connection-level unavailability. This slice qualifies emitted neutral host/receiver transport and the parent decoder; it does not prove the original application's unavailable receiver is fixed or that an older captured receiver uses the current handler.

## Explicit lakehouse publisher database membership

Lakehouse publisher artifacts now carry `databaseConsumerNodeIds: []` from their owning emitter into the public runtime bundle. Their event-to-dataset runtime has no transactional database consumer; explicit empty membership therefore grants no database connection. Local/cloud artifact readers preserve the field, and the existing membership validator continues to refuse missing or foreign declarations. Migration prerequisites consume the same emitter declaration instead of supplying a separate empty override.

Kubernetes/cloud deployment artifact specs also gain the explicit empty list. Their configuration/spec hashes therefore change and plans must be regenerated; runtime source-byte digests, migration prerequisites and database grants are unchanged. Older bundles remain readable, but native admission still refuses missing membership.

This addresses native Local admission failing at `WORKLOAD_CONNECTION_MEMBERSHIP_MISSING` after identity-effect selection. It does not establish live publication, original application readiness, credentials, migrations or restart recovery.

## Local public-helper identity callback effects

Agentic Local profiles now declare a separate genuinely qualified `IdentityProvider.named('primary')` callback implementation for an external callback identity, alongside the unqualified root. Each root has exactly one selected binding. The supplied database edge is explicitly provided with only `database.read`/`database.write`; the compiler's single-binding, callback-origin, digest and dependency checks are unchanged. Private-constructor and owned identity implementations retain their existing shared declaration.

This fixes the public external `AgenticStarter.identity({issuer, connection})` shape failing managed HTTP identity-effects compilation. It is distinct from imported web host scalar configuration delivery. The selected implementation plan changes for external callback Local identities; old retained authority is not silently re-keyed or adopted. Neutral worker discovery and HTTP emission qualify the lowering; original consumer admission/startup, live identity requests, credentials and restart recovery still need their own evidence.

## Selected assembly authority across isolated hosted discovery

The owned worker return path restores the genuine requested assembly profile in the compiler parent using current discovery provenance and exact plan/binding correspondence. Public Vite hosted generation can retain selected IdentityProvider constructor/callback authority; copied graphs and caller proofs remain unauthorized. No profile downgrade, in-process fallback or deployment authority transfer. Owning emitted-worker/private identity tests, both public Vite identity shapes, the31-test Vite adapter file and the native issuance gate pass. Removing parent restoration fails all3 new hosted cases and restores exact source. Exact pack/review and the original consumer build remain delivery gates.

## Named application-host remote readiness

Host readiness reports each remote health receiver name, exact target node/runtime workload identity, last HTTP status and observation age. Parent timeout diagnostics preserve a bounded scrubbed projection and support legacy name-only captured responses; raw URLs/errors are omitted. Declared receiver readiness resolves before the host startup permit, with a neutral six-child/four-permit regression. Readiness decisions and deadlines are unchanged. See docs/local-application-host-readiness.md; qualification and original replay remain gates.

## ApplicationHost aggregate readiness diagnostics

Generated host readiness includes local gateway/object readiness, remote dependency totals, pending count and first pending index. Its selected operation-authority phase/wait point is included when configured. The parent retains only closed flags, numbers and existing allowlisted phases; names, URLs and dependency errors are omitted. This reports completed responses and cannot expose a handler stalled before producing a response. Readiness decisions, checks, observation effects and deadlines are unchanged. Full emission/real-child and refusal controls remain qualification gates.

## Native Local reserved SignalStore database slot

The successor scopes APPLIK8S_SIGNAL_DATABASE_URL to a workflow artifact that declares its actual SignalStore database connection. It matches that exact scoped connection; signal-free workflows and hosts receive no alias and do not fail on multiple databases. Missing or conflicting declared binding refuses. This supersedes the earlier released projection that preferred stream consumers for all workflow/host workloads. No consumer membership, grant, resource or ambient database default is added. URI stays out of plans and is redacted as sensitive. Legacy/Kubernetes/AWS paths unchanged. See docs/local-native-signal-database-slot.md; original replay remains the delivery gate.

## Bounded generated JSON representation memo

Repeated exact JSON documents reuse the gzip9/sha256 emitted expression within a bounded compiler-process memo. Every call still serializes; emitted complete payload, digest/length checks and fresh runtime JSON.parse are unchanged. No callback/source proof or catalog authority is cached. Host policy: 64 entries / 8MiB logical UTF8 key+output, LRU and oversized/failure fallback. No original compile-time improvement claimed; see docs/generated-json-render-memo.md.

## Native keeper sustained-parent-stall watchdog

A private monotonic progress stamp and independent Worker watchdog stop renewal after a sustained parent event-loop stall. Default threshold 1200s, sampled at most every 1s; default 30s lease TTL and strict claim fence unchanged. Responsive long-lived API claims have no total-age cutoff. Privileged internal finite policy is captured before Worker startup; no app/HTTP/env override. Duplicate activation refuses before allocating a ticker. See docs/local-native-claim-keeper.md for pending heavy-host qualification and timing limits.

## Optional catalog snapshot failure fallback

If the optional preparation snapshot fails, staging/activation falls back once to the canonical locked transaction and authoritative reread. A private marker scopes the catch to that optional read; catalog validation, conflicts, locked reads and writes retain their exact failures. This supersedes the earlier deliberate snapshot-error refusal decision. Existing released tuples stay unchanged.

## Cold catalog preparation without advisory wait queues

PostgreSQL catalog staging/activation elects a writer with the existing canonical application lock; other starters poll committed state outside transactions. Locked candidate/active/predecessor reads use one statement, with compatibility/reference checks preserved. All catalog lock sites use pg_catalog-qualified functions. Existing equal-digest fast paths and numeric lock-key/holder correlation remain. The 30s host poll budget does not cancel in-flight SQL or bound writer/commit time. Original application readiness remains unqualified; see docs/local-application-lifetime-map.md.

## Native Local independent exact-claim renewal

Native Local operation renewal now runs on an internal prewarmed Worker while parent compilation blocks. The existing 30-second default TTL, exact-claim expiry/currentness fence and main-owned acquire/commit/release authority are unchanged. Check-specific numeric diagnostics and bounded keeper RPC/shutdown handling preserve all distinct failures. See `docs/local-native-claim-keeper.md`. Original application readiness and stopped-root recovery remain unqualified.

# Release Notes

Anonymous query snapshots remain usable in mounted React queries. The gateway indicates when a snapshot has no subscription, and the client preserves that marker through hydration and reauthorizes each refresh.

## Selected callback dependency preparation (unreleased successor)

The compiler can prepare existing selected private-provider helper declarations
once and emit them through a private frozen lookup module. Each candidate is
independently recomputed before emission. The runtime still reads authored source
and hashes its exact resolution context plus host transform strategy/version;
changes miss preparation and use the original resolver. Caller callback
descriptors cannot install dependency text, and graph copies receive no table.

The internal optional preparation key changes serialized callback/dependency
bytes and their containing digests; a qualified successor requires rebuild and
re-admission. Original locations/import resolution, closure gates and selected
runtime authority remain. Only already-selected declarations are retained, not
whole module source or authoring-time values. The initial scope excludes other
callback contexts and does not claim every child TypeScript transform disappears.
Source tests, relevant package typechecks and the canonical build pass. The
measured compiler/child Node pair avoids module erasure; another transform host
intentionally misses. Original timing and full frozen/release qualification
remain unproven. Imported guard aliases are prepared only from one unambiguous,
unshadowed same-file registration matching the selected constructor and
implementation; the exact runtime token guard check is unchanged.

## Aggregate startup snapshot budget (unreleased successor)

The optional restricted PostgreSQL failure snapshot now has one five-second
host diagnostic budget for its complete eight-member wave, including custody
checks, connection/query work and close. A timeout returns the completed prefix
with `deadlineExceeded`, budget and elapsed time; it cannot replace the primary
startup error. The dedicated diagnostic connection closes on cancellation, and
every subsequent custody/SQL frontier refuses after the deadline. An already
running uncancellable custody read may finish later; its result is discarded and
cannot start another query, publish a late member or extend the failure hook.
This is a bound on diagnostic waiting, not on application teardown or all host
commands. The snapshot remains ephemeral; a durable private file is still open.

## Catalog preparation under parallel startup (unreleased successor)

The PostgreSQL repository offers one consistent preparation snapshot. Equal
already-staged/active catalogs use this read-only snapshot, preserving predecessor
and compatibility metadata; already-active activation is also read-only. New,
missing, conflicting and actual staged transitions retain the original exclusive
lock and re-read path. Repositories without the optional snapshot keep the old
behavior. No static-authority, grant, source-currentness or migration check is
removed. A snapshot no-op can complete before an overlapping replacement commits;
a subsequent call sees the replacement and refuses a draining revision.

The restricted startup snapshot now projects numeric advisory lock identity and
same-key sampled granted PIDs. It returns no label, query, application/user name
or Node/backend mapping. Same-key correlation is not a proof of blocking: rows
are bounded, modes may be compatible, and another-role holder is not exposed.
A neutral real PostgreSQL control covers 35 equal already-active stagers with
200 ms client latency, zero transactions/writes and a fixture-derived deadline.
Cold first writers still serialize under the original lock.

## Native startup admission (unreleased successor)

Native API roots now bound concurrent child starts through first readiness.
Permits are released when startup settles, while Alchemy retains child lifetime
ownership. Existing declared dependencies resolve before admission; queued
cancellation cannot spawn a child, and an admitted child cannot expire on the
queue timer. No port, environment, credential or catalog authority is invented.

The constructor-only `startupHostPolicy` captures three positive safe-integer
fields: `maximumConcurrentStarts` (up to 256), `maximumStartupTimeoutMs` and
`maximumQueueWaitMs` (up to 600000 ms each). Its own data fields are validated
and copied before private writes; accessors and extra fields refuse. No graph,
HTTP or ambient environment value supplies it. Conservative operator defaults
are min(4, available CPUs), 120 seconds child budget ceiling and 300 seconds
queue ceiling; these reserve startup CPU for services already running and keep
development starts finite. Another host can explicitly select another policy.

The currently admitted compiler workload count sets a batch factor of
ceil(count / concurrency). The declared child budget times that factor is capped
separately for readiness and admission queueing. Updates/recovery refresh the
count from the same genuine workload contract. Readiness starts after spawn;
environment/currentness/cleanup retain their existing separate semantics, so
this is not an absolute whole-operation deadline. Failure observations expose
configured/effective budget, count, batch factor and queue/admission times.
Catalog staging remains per-runtime with its existing transaction lock.

## Scoped catalog wait labels (unreleased diagnostics batch)

Completed catalog read/write/transaction observations are cleared, so an
unobserved subsequent repository call cannot inherit a completed SQL label.
An older overlapping call cannot clear the latest observation. Cleanup callbacks
are synchronous and isolated from the exact query failure. Missing labels remain
unknown; no additional SQL, lock, readiness or authority change is introduced.

## Callback metadata startup work (unreleased successor)

The shared compiler instrumentation erases TypeScript inside callback metadata
strings before both discovery and runtime bundles are emitted. Valid JavaScript
text stays byte-identical, including module-context syntax such as import.meta;
callback-specific downstream policy remains intact. Authored locations, module identities, dependency
getters and actual callback objects remain intact. This does not mark callbacks
as generated or bypass closure analysis. Typed serialized callback/configuration
digests may change with erasure formatting; rebuild and re-admit the new cohort.

Remaining whole-module syntax transforms use a process-local exact-input/mode
cache, capped at 128 entries and 8 MiB of UTF-8 input/output accounting. It caches
only pure syntax strings, never bindings, credentials, locations or authority.
Changed input, failed transforms and oversized entries recompute through the
existing path. Whole-module TypeScript erasure can still occur once per unique
input; this is not a claim that all child TypeScript work or warnings disappear.

The neutral emitted-child regression rejects callback TypeScript erasure and
checks matching constructor metadata/digest in discovery/runtime. A fresh-process
single-versus-32-child listener measurement uses warm OS caches and excludes SQL
and application context bootstrap. The original startup cause remains unproven;
readiness deadlines, concurrency and catalog authority are unchanged.

## Owned startup PostgreSQL wait observations

Catalog stage/activation reports its current connection, advisory lock, read, write
and commit wait point without additional SQL on the catalog transaction. At an
owned process startup failure, the API runtime captures one restricted-role SQL
snapshot per apply wave before propagating the original cause and closing the
child scope. It re-proves the selected physical PostgreSQL root and active epoch
at each observation frontier. SQL and connection work use server/driver timeouts;
existing custody checks are not claimed to have a hard deadline.

The diagnostic connection pins search_path to pg_catalog and qualifies its
system catalog/function references, so application lookalikes cannot replace
the projection. The fixed read-only projection reports current-role/current-database session
PIDs with backend-start times, state/wait event, lock type/mode/granted and the
server connection ceiling. It excludes query text, application/user names,
endpoints and credentials. Host bounds are 64 activity and 64 lock rows for up
to eight selected members, with truncation recorded. A snapshot describes the
selected database, not a proven Node-PID-to-backend mapping. Restricted visibility
or currentness failure yields unavailable, without privilege widening or retries.
The original startup error remains exact, even if observation fails.

No deadline scaling, shared catalog stage, startup staggering, stopped-root
adoption or original-application Ready claim is introduced. A neutral API-owned
real PostgreSQL control observes 24 held advisory-lock waiters and convergence
after release; the original graph still needs its own replay.

## Completed clean-stop custody (unreleased successor)

An API application completion receipt is now distinct from finite native
execution. Source-owned completion evidence records the original native Ready
journal, decoded Alchemy resource records, retained volume identities, exact
removed container/network IDs, stopped process IDs and signed detached backing
with its unchanged empty placeholder and durable identity pointer. Docker and
backing post-observations are read-only; no inactive attach/detach probe runs.

The API persists this evidence only after an actual Ready CAS and successfully
joined application/teardown return under the original claim. Never-Ready stops,
failed callbacks, incomplete teardown, changed custody and copied evidence do
not produce restart eligibility. Validated borrowed-lease wrappers keep their
nominal original identity; structural or spread copies do not.

This precursor does not enable stopped-root re-admission or crash adoption.
Delete-policy data and domains outside the native cohort's proven Docker
contexts keep existing teardown behavior without retained restart evidence.
Owned container IDs are captured at real creation and enforced during normal
teardown as well as initial-failure cleanup; copied-label replacements are
refused. Qualification is pending; this successor is excluded from d9010806
and its development intake release.

## Reactive runtime layout and startup boundaries

API-owned child startup timeout/early-exit errors expose the existing fixed
reason as code metadata, with readiness classification, PID, observed exit
code/signal, configured startup timeout, attempt count and last HTTP status when headers arrived. These
facts are captured at failure, before owning teardown. No response body, URL,
environment or credential enters that metadata. HTTP headers alone do not prove
body retirement or every readiness check succeeded. Existing messages,
authority precedence, deadlines, signals and joined cleanup remain unchanged.

Failed primary JSON health responses are inspected within a 4 KiB body bound
and the existing probe timeout. Only framework booleans and nonnegative integer
progress/timestamp fields become diagnostic metadata. A child-reported error
is retained, after bounded best-effort redaction, only in a non-enumerable private
data descriptor; unknown fields and whole response bodies are never copied.
The command-processor producer publishes its existing named startup dependency
and retry attempt before each awaited frontier (operation authority, outbox lag,
event-log verification, command consumer). Retry timing and readiness decisions
are unchanged. The parent recognizes only these fixed supplier labels.

The classification distinguishes startup-dependency-pending and startup error,
as well as first-cycle-pending, a reported cycle error,
not-ready-after-success and stopping where that shape exists. Child-reported
flags are observations, not trusted readiness; HTTP status and currentness
remain authoritative. Other readiness endpoints and successful responses keep
their existing cancellation-only path.

The last complete token-matched diagnostic frame is retained as a bounded,
non-enumerable data field on the private startup error. It passes the existing
full-value Secret redactor and best-effort syntax/control scrubber; ordinary,
forged-prefix, incomplete and malformed stderr is never copied. The rendered
field is capped at 8 KiB with an oversize marker, allowing bounded escaping and
redactor expansion. Observation timing is relative to failure-object creation,
not caller delivery: a later frame can arrive during finalizer drain and must
not be promoted to its cause. Observations can update until scoped stream delivery closes; this adds
no new wait or signal. It grants no authority, and the child can forge a frame
with its readable correlation token. Existing arbitrary-secret scrubber limits
remain; operators must keep descriptor-captured diagnostic text private.

Reactive runtime bundles retain minification, complete operation catalogs,
length/digest-checked hydration, external sourcemaps and authored callback
provenance while requesting an approximate 160-character physical line layout.
This is an owner presentation policy, not a hard line cap or a promise of
smaller/faster compilation. Escaped physical newlines preserve literal values;
output bytes, maps and source digests change. Other emitter families retain
existing layout.

Local stream-processor refusal diagnostics now name a bounded, sanitized
processor identity and numeric values or nonnumeric types. Unresolved string
contents are withheld. Kubernetes and aws-local keep the required environment
control path. Deployment resource output and historical supervisor env entries
remain for compatibility; generated Local processors use selected constants and
the API-owned native process contract does not issue these capacity env slots.
The earlier wording did not distinguish these output paths.

Native framework bootstrap sets lock_timeout once through the shared helper
and retains its 15-second statement timeout, legacy family key, current-authority
checks and connection cleanup. Transaction-local lock_timeout covers DDL
catalog/table locks as well as advisory locks and can produce unretried 55P03;
it is not an overall transaction or startup deadline. Unqualified callers resolve
current_schema() and must align search_path with peers sharing physical tables.
The bootstrap key is distinct from ordered-migration keys; arbitrary concurrent
migration and bootstrap are not mutually serialized. Live evidence for the
prior release covers search and native only, not every store family. If both
initialization and cleanup fail, AggregateError retains primary in cause and
errors[0]; a single failure remains the original object.

## Local stream-processor deployment controls

Generated Local reactive stream processors use the selected graph's concrete
concurrency and maxAckPending values directly, matching the existing Local job
processor boundary. Compilation refuses unresolved or out-of-range controls:
concurrency must be a safe integer from 1 through 64, and maxAckPending must be a
safe integer from concurrency through 65,536. No ambient env value or default
substitutes for a missing selection.

Kubernetes and AWS retain their explicit environment projection and runtime
integer guards. Event and batch invocation modes share the same Local selection
rule. Database, provider credentials, framework secrets, endpoint projection,
migration authority and callback provenance are unchanged.

## Shared PostgreSQL runtime bootstrap

The experimental `@applik8s/runtime/postgres-schema` helper serializes complete
runtime DDL groups in a transaction over an already owned SQL connection. One
database/schema advisory lock precedes existing family locks, coordinating stores
that share tables and families that create the same custom schema. Unqualified
DDL resolves the actual session schema; explicitly qualified stores retain their
validated schema. DDL text, row-operation locks and verify-only paths retain
their behavior. No SQL error is swallowed or retried by the helper.

The owner default is a transaction-local ten-second `lock_timeout`, matching the
existing native framework policy. Direct trusted helper callers may capture a
finite policy from 1 to 60,000 milliseconds; zero (PostgreSQL's unbounded setting)
and invalid/accessor policies refuse before a transaction opens. This is a
per-lock wait policy, not a total transaction or application-startup deadline.
The helper does not read environment, graph, HTTP or consumer values for policy.

The sweep covers Signal, managed models, Saga, schedule state/occurrence (native
and AWS), decisions, query batches, identity, AI attempts, conversations, MCP
sessions, research, operations authority/observations, search, jobs, processors
and native framework preparation. MCP prepares its operation catalog before its
separate session transaction, avoiding nested schema locks. The exported
unsafe-only observation SQL routine remains caller-transaction-owned; repository
migration uses the shared helper and verification remains read-only.

Generators for application-model/relational migration SQL retain the ordered
migration owner's authority; independent concurrent script execution is outside
this runtime-bootstrap contract. Alchemy lease SQLite, development-journal
SQLite and ClickHouse HTTP DDL use separate engines. Real PostgreSQL concurrency
qualification now also exercises the existing neutral API-owned restricted
PostgreSQL lifetime: two matching advisory-lock waiters, independent schema
progress, real SQLSTATE 22012 rollback/release, and SQLSTATE 55P03 at an explicit
250ms host lock-wait policy. Its update, process/database restart and awaited
teardown pass. Other store families have constructor wire regressions, not
individual live concurrency proof; no original application readiness is claimed. This adds no
connection, migration admission, provider lifecycle or retained adoption grant.

## Native generated-process startup diagnostics

Verified `.mjs` workloads launched by the current Node executable on a POSIX
Node host preload a private uncaught-exception observer. The original file stays
the main module; application argv, cwd, environment and observable execArgv are
preserved. Other executable identities and CJS/JS entrypoints retain direct
launch. The observer preserves Node's default handling and exit behavior and
performs no retry or readiness/state transition.

The observer sends a bounded encoded diagnostic frame before Node's fatal
formatter can spend its output on a large minified source line. Only complete,
strict encoded frames decode; incomplete, malformed and oversized encoded data is
withheld. Decoding precedes existing full-value secret redaction. Messages up to
512 UTF-8 bytes are captured whole before redaction and visible escaping; larger
messages produce an oversize marker.
Complete messages first pass the declared full-value Secret redactor. The decoder
then scrubs credential URL userinfo, Bearer tokens, common token query parameters,
quoted or unquoted credential/key assignments (including JSON keys, camelCase,
passwd, private-key, access-key and session-id variants), and whole Authorization
fields regardless of authentication scheme. This cannot recognize every opaque
undeclared secret. C0/C1, directional marks, bidi controls and Unicode line/paragraph
separators become visible escapes, and message text cannot
reuse the diagnostic header. One random 128-bit token in the preload specifier URL
correlates each launch with its decoder; unrelated prefix text remains ordinary
application stderr. This is diagnostic correlation, not application authority or
a security boundary against code that controls the process. The token is not an
environment slot or retained state. The specifier remains visible in same-user
process inspection
and to earlier preloads; the monitor removes its own execArgv pair before main.
Unlabelled JWTs, AWS key ids, long hex/base64 strings and obfuscated key names are
not classified by value shape. Unquoted credential fields consume their full
field (and unquoted Authorization consumes the remaining message), so diagnostic
context after them may be omitted. Stack locations are numeric line/column
coordinates in the minified artifact, not mapped source frames.

This is an owner memory bound, independent of any consumer and without an atomic
stdio-write assumption. No raw stack/source is emitted by the observer. Normal
Node diagnostics still run afterward. The global observer can also report an
exception subsequently handled by an application handler; it does not handle it.

## Shared schedule bootstrap

Schedule state initialization transaction-locks its fixed shared table schema.
Native and AWS occurrence adapters share one bootstrap lock, including existing
AWS ALTER/backfill statements. Application/environment/invocation mutation locks
remain separate. Only search and these schedule families are addressed; other
specialized startup DDL in the audit remains open. None of these diagnostics or
locks proves original application readiness or enables stopped-root adoption.

## PostgreSQL search bootstrap concurrency

Search runtime constructors serialize their shared schema/table/index bootstrap
in one PostgreSQL transaction using a schema-scoped transaction advisory lock.
Different logical indexes and revisions sharing that backend schema use the same
bootstrap lock. Other schemas remain independent. Existing per-index mutation
locks and idempotent state insertion are unchanged. A failed DDL statement rolls
back and remains the original error; duplicate-key errors are not swallowed or
retried. This addresses concurrent catalog/type creation despite `IF NOT EXISTS`.

## API-owned native retained artifact budget

`openApiLocalNativeOperationController` accepts the host-owned per-compile
`retainedOutputBudgetBytes`. Omission remains 700 MiB; zero is a diagnostic
deny-all control. The compatibility host policy bounds one measured logical
inventory to a historical 2 GiB compatibility default, subject to change through
a documented release. The value has no independent capacity derivation; hosts
choose their own grant using available disk and measured output requirements.
This is an operator policy, independent of any application's graph or data.
A trusted host may set `retainedOutputBudgetHostPolicy: { maximumBytes }` to
another finite nonnegative safe-integer ceiling, then choose a per-compile budget
within it. A graph, HTTP request or ambient variable cannot supply that grant.
Policy descriptors and the budget are captured before I/O; invalid or over-policy
values refuse before state/private-root writes. The measured refusal, generation
identity and retention lifecycle remain unchanged. Larger ceilings require the
operator to own their disk/campaign limits; this is not a process memory cap,
service quota or proof that an application fits. See
[host artifact budget policy](docs/native-artifact-host-budget-policy.md).

The over-policy diagnostic now reports the captured host maximum and says
`host policy`, replacing the earlier fixed `2147483648` wording. Callers matching
the old message text must update. If the host maximum is below 700 MiB, omitting
the requested budget refuses; explicitly choose a budget within that grant.

Native retained output now uses the existing lossless debug capsule
for generated TypeScript/esbuild metadata; runtime modules are not repacked.
The existing D2 cap keeps the last three completed owned runs in disposable
`.applik8s/check`, `generated` and `web-artifacts` categories. State/local/runtime/
deploy and API runtime generations remain protected; D2 is not a total history
byte cap. Original consumer admission/startup needs the exact released replay.

## Complete dollar identifiers in callback closure analysis

Callback free-identifier analysis now retains complete JavaScript dollar names,
including `$name`, `name$` and `$`. Local declarations no longer become false
free references; free `$process`/`$globalThis` do not inherit the allowed status
of their different global names. Literal/comment stripping, member offsets,
computed/spread/template references and global policy are unchanged. This is
closure-token correctness. The sibling member/function/alias and declaration
scanners now retain dollar names too. Keyword-lookalike calls such as
`$function(...)` or `input.catch(...)` cannot manufacture local declarations.
This corrects the supported static lexical shapes; computed/dynamic operation
selection receives no new authority. Imported-guard reference resolution also
refuses catch/loop-head/enum/namespace shadowing; the existing instrumentation
fallback remains present.

## Imported provider validators in minified runtimes

Private provider registration now preserves an imported `accepts` guard reached
through immutable local aliases as its authored reference. The generated
validator retains the real imported function's lexical closure after bundling
and minification. Mutable aliases, shadowed imports and dynamic expressions
receive no new capture exception. Exact provider-guard equality and callback
source matching remain enforced; minified helper identifiers are never guessed.
This changes the captured validator digest and needs a fresh exact cohort intake.
Existing unknown or stopped roots gain no retry/adoption authority.

## Selected unqualified identity callback roots

A genuinely selected external IdentityProvider with four captured, explicitly
authored callbacks now uses the maintained constructor/validator closure for
managed admission. Exact binding and callback stamps remain required; copies,
missing methods and unsupported obligations refuse. No callbacks or credentials
are synthesized. See [selected callback runtime](docs/selected-identity-callback-runtime.md).

## Native composed identity configuration and qualified browser construction

The API-owned Local compiler resolves declared scalar private constructor
configuration from the host's explicit typed configuration map. The supported
subset is string, URL, integer and boolean, including supported declared scalar
defaults (zero/false preserved). Missing required, malformed, optional without a default,
conflicting and process-control settings refuse. Values hydrate from owned
private generation files, stay outside the child environment and public process
props, and participate in the existing streaming diagnostic redactor. Changed
values invalidate the same issuer's compilation cache and process generation.
Cached admission rechecks its exact private files without creating or repairing
missing data. This does not select credentials from configuration or ambient
environment.

For the composed identity, the five privateRuntime OAuth settings use files. The
three non-secret browser issuer/public/admin endpoints retain the maintained
explicit child-environment route, as permitted by the 2026-10-09 owner policy
clarification. Their values now join diagnostic redaction; they are absent from
public process props and API state. Credentials remain protected references.
The compiler fsyncs every private file in an exclusive staging directory and
atomically publishes the complete configuration directory. Concurrent identical
publishers verify the same complete bytes; mismatched or tampered finals refuse.
Interrupted staging is never treated as a published generation.
A generation's private file set and values are immutable: added members or
rotation need a new API-owned generation directory. Existing incomplete or
changed finals refuse. Interrupted staging can accumulate; automatic
reclamation is not provided.

An inline qualified external IdentityProvider can now use its genuinely captured
four maintained callbacks and contract guard. Parent dependency projections bind
the callback content and the actual selected configuration; copied JSON is not
constructor origin. Receiver-dependent callbacks refuse rather than lose instance
data. Known transient discovery-bundle locations are omitted from diagnostic
provenance; authored module locations and callback bodies remain bound. Exact
explicit database edges remain independently proved.
Typed HTTP, inferred GET query receivers and ApplicationHost workloads include the identity they construct in
runtime reachability, without projecting unused qualified providers or unrelated
workloads. Existing Kubernetes ConfigMap/Secret lowering remains separate.

This supersedes the constructor/projection limitation in the selected dependency
closure note below for this supported subset. Credential-only private inputs,
optional private configuration without a default and other callback families remain
refused. The reactive query compiler receives the exact Local private-configuration proof;
missing or mismatched proofs refuse, and Kubernetes keeps its ConfigMap guard.
Supplier regressions clear the two named B07 compilation boundaries;
original consumer admission, real issuer/grants, authenticated startup and
restart recovery require their own exact-cohort replay.

The owning native scope now revalidates an immutable ready-record origin pointer
before and after teardown. This custody groundwork enables no stopped-root,
cross-API-lifetime or crash adoption; those recovery boundaries remain open.

## Explicit 1 GiB native capacity backing — v0.9 candidate

On Darwin with the selected `orbstack` Docker context, literal `storageSize: '1Gi'`
for local JetStream or local S3 now selects an API-owned fixed APFS sparse-image
backing. The existing private artifact root issues its exact paths; there is no
new environment selector or missing-size default. The image has 2,097,152 sectors
(1,073,741,824 nominal bytes); filesystem metadata reduces usable data space.
This is a hard storage bound, not a reservation or a promise of 1 GiB usable data.
ENOSPC and UUID continuity are evidenced by backend probes; API-owned overflow
and NATS/SeaweedFS full-disk behaviour remain unqualified.

The real named data volume binds the owned mounted filesystem. The same Alchemy
root owns image custody, ephemeral mount, volume, container and readiness.
Activation and stopped recovery require the exact mounted image, intrinsic APFS
UUID, file identity, capacity, driver options and current operation authority.
Copied receipts, missing/changed images, foreign paths, ordinary unmounted
folders and unsupported sizes refuse; existing retained data is never formatted,
resized or regenerated. The existing operational claim now preserves the exact
image identity separately from Alchemy's discarded retained resource row;
reopening custody still requires the original signed manifest and native key.
This does not enable stopped-root API startup or resolve a crash frontier.
JetStream retains its image; S3 follows its authored
retain/delete policy, and delete destroys all data in its selected backing.
A delete-policy binding is single-use within that operation: its original identity
receipt remains as an anti-fresh boundary, so later reconciliation refuses rather
than recreating deleted data. Reuse requires a separately owned fresh allocation;
clearing the record or regenerating custody is not a supported reset.
After clean teardown the retained Docker bind volume has an absent mount target.
A crash can leave the image attached; new scopes refuse it, and no automatic
adoption, force-detach or native reset is supported. See the retained-capacity
operator diagnosis in `docs/local-postgres-provider-integration.md`.

This supersedes the blanket native `storageSize` refusals below only for that
explicit qualified host/size route. `2Gi`, storage-class overrides, other sizes
and other host contexts remain refusals. Original applications must explicitly
select the supported Local size before intake; their authored 2 GiB graphs are
unchanged. The neutral API lifecycle passes event/object readback after HTTP,
NATS, S3 and PostgreSQL restarts, a source update and awaited teardown. Physical
UUID/file/capacity observations are retained across those phases. Frozen artifact
review and exact released-cohort original consumption remain separate gates.

## Native lakehouse publisher readiness

Local lakehouse publishers now declare and implement a loopback HTTP readiness
listener through the existing API-owned process lifetime. Ready requires the
actual event consumer and listener startup; drain immediately makes it unready,
joins listener retirement and closes the owned consumer/runtime. Missing or
invalid allocated listener input refuses. Native source does not use shared
host `/tmp` marker files. Kubernetes and AWS publishers retain their existing
container exec readiness and publication contracts.

The compiler binds local readiness to its matching local source/digest. It
preserves the publisher and its durable consumer dependencies rather than
omitting it from native placement. These source controls do not qualify original
publication, acknowledgement, restart recovery or full application startup.

## Required PostgreSQL access identity in native admission

The native PostgreSQL contributor accepts the normalized identity of the required
`postgres.rls(...)` policy already validated by `Database.postgres.local`. It
rejects global defaults, foreign context trust, extra fields and malformed
identifiers. The selected graph must preserve that exact policy identity.
Separate primary and scoped database bindings, private credential artifacts,
restricted runtime roles and generated RLS policies remain distinct. This is
policy metadata support; it does not manufacture a trusted context, authorize SQL
or qualify the original application's startup and tenant isolation.

## Selected provider dependency closure

Native selection now accepts an implementation selected through a bound provider's
exact dependency closure, including an inline qualified external browser identity.
It preserves the actual top-level binding set and refuses orphan members, cycles,
changed graph dependency projections and changed private operation authority.
Structural cohort refusals name the failed selection check. Unsupported private
external projections name each provider identity and qualifier, with the missing
configuration, credential, callable-runtime or dependency-constructor reason;
configuration values are never included. This corrects the
flat binding cardinality check; it does not yet qualify private constructor
lowering, generated browser authentication or original application startup.

## Readiness authority and bounded process retirement

Known connection/socket failures and the readiness probe's own timeout now
report unready, allowing the same API root to reconcile a stopped HTTP process.
Credential errors, unknown or falsy probe failures, and operation-fence failures
remain terminal rather than becoming retries or a manufactured startup timeout.

A selected S3 bucket or JetStream transport can lose readiness while Docker is
still completing an owned container stop. Eligible probe failures receive a
two-second read-only physical settle window, with complete container, volume and
mounted-backing custody checked on every pass. Only a proven exited container
admits recovery; the authenticated bucket or broker probe is attempted once at
this seam. A running missing bucket/stream, changed custody, unknown failures and
one-shot authority loss remain terminal. JetStream retains its existing
transport connection retry budget before this physical settle window.

A lost nested readiness fence now preserves its original failure instead of
retrying until a readiness timeout. This includes one-shot and falsy failures.
A real owned HTTP process that ignores SIGTERM is retired by the existing API
process-group escalation, with PID/group absence required before scope close.
This control does not qualify the earlier direct-SDK Hatchet transport hang.

## Conflicting identity connection projection

A selected Ory connection with both explicit external endpoint environment and
identity infrastructure now refuses before workload projection. Owned Dedicated
selection retains Kratos and Hydra infrastructure; external selection still
requires each explicit endpoint. Neither connection silently overrides the other.

## Inspectable maintained browser identity composition — v0.9 candidate

Maintained Local, Starter, Dedicated and External identity hooks now accept the
existing provider-evidence/admission result union, matching Developer and the
public IdentityProvider token. Resource/browser compositions can return verified
identity evidence; they need no casts or fabricated admission stamps. Canonical
authority/catalog admission remains owned by the existing runtime.

`AgenticStarter.identity` now preserves first-party implementation metadata and accepts an optional existing `IdentityProvider.named(...)` token for inline private browser composition. Its maintained callbacks and typed issuer/public/admin settings survive profile wrapping, alongside one real selected database edge and existing main identity role IDs. Default unqualified inline dependencies and metadata lookalikes remain refused. This is authoring support; browser, bearer/grant and external-service qualification remain separate.

Generated host private identity analysis now uses the selected `ApplicationHost` namespace, matching resource emission. Graph namespace and `default` remain fallbacks when the host has no namespace. The original Secret namespace check still rejects a different worker namespace; no application metadata workaround is required.

## API-owned local Hatchet resources — v0.9 candidate

A selected `WorkflowEngine.hatchet` stack now contributes an independent operational PostgreSQL database, retained data volume, private network, pinned Hatchet Lite engine, and authenticated readiness resources to the existing API-owned Alchemy root. The application database remains a separate binding. Admission preserves the authored worker slots and replay policy and binds all six physical resources to the operation selection. Missing or unsupported connection, database capacity, storage, TLS, or scaling inputs refuse before activation; no ambient Hatchet credentials are selected.

Generated SDK consumers receive a tenant token from private owner-only artifacts. HTTP callers using `WorkflowGateway.local` receive only their declared caller token and loopback gateway endpoint. The existing framework resource authority runs as another managed process in the same root, with a stable private admission-state path across source updates. Readiness checks the database, authenticated engine API, registered worker, and authenticated gateway; a listening socket alone does not establish application readiness.

Recovery reuses exact container/network/volume identities and the original bootstrap keys and token. Only an owned stopped container permits restart; missing, foreign, changed, expired, or partially bootstrapped state refuses without key generation or token reminting. The generated tenant token has an explicit 90-day lifetime and grants the reached SDK workloads access within that local tenant. Teardown stops managed processes and removes the two containers and private network while retaining the operational database volume. This candidate's source checks, local-Docker lifecycle qualification, exact package release, original consumer admission, Kubernetes profile, and EKS profile are separate evidence stages.

Generated HTTP workflow observation keeps its 30-second default and honors an explicit integer window up to 120 seconds, with request abort and explicit cancellation unchanged. Recovering a stopped selected dependency creates a new managed-process generation while preserving artifact, binding and admission-state identities. A dependency stop racing either SQL or authenticated engine observation receives the stopped recovery code only after complete fresh custody and credential validation.

The local Hatchet credential boundary protects serialized plans, Docker container configuration and owner-only host files. Bootstrap migration/admin commands receive database/admin credentials temporarily; this successor removes those exports before the long-running engine reads its private configuration files; container-root, daemon and same-user process inspection remain trusted access. Reached SDK workloads receive the explicit tenant grant described above.

After full teardown, a retained Hatchet volume and artifact directory cannot be re-admitted by a new API process: the in-memory credential capability is gone, and fresh admission safely refuses with `LOCAL_HATCHET_RETAINED_ARTIFACTS_INVALID_NO_ADOPTION`. Use a separately authored fresh allocation or a separately authorized reset of exact retained resources after custody and data disposition are established. No retained adoption, automatic cleanup or credential regeneration is supported.

The released 2eb33470 HTTP test covers SIGKILL crash recovery; its SIGTERM behavior remains bounded by the recorded cef71c37 failure. This successor closes HTTP ingress immediately, stops healthy responses during retirement, aborts unfinished request observations after a 1.5-second drain, attempts known client cleanup and exits within a 4-second process-local bound. Client disconnect also aborts `request.signal` for every generated route; handlers must account for cancellation rather than assume completion after disconnect. `/healthz` and readiness return 503 while stopping, including during Kubernetes termination grace. The existing API process-group fence and escalation remain unchanged. Live SIGTERM retirement timing is required before closing `S1-HTTP-GRACEFUL-HATCHET-DRAIN`.

## API-owned local S3 resources — v0.9 candidate

Selected `ObjectStorage.s3` bindings with `ownership: 'direct-provisioned'` and `provisioning: { kind: 'local-s3' }` now contribute a pinned SeaweedFS container, data volume and authenticated bucket-readiness resource to the existing API-owned Alchemy root. The issuer binds exact Docker context, resource names, loopback port and private artifact directory into operation selection and physical collision checks. Workload lowering projects public bucket/endpoint/region settings and hydrates AWS credential slots only from the issued private capability.

Private configuration remains in owner-only files mounted read-only; credential values are absent from serialized container properties and plans. Readiness signs HeadBucket for the exact allocated loopback endpoint, refuses redirects and sanitizes provider failures. Current operation authority is checked around filesystem and provider observation. Recovery preserves the container/volume claims and private credential identity; missing, unsafe or changed retained artifacts are refused without regeneration.

The selected local credential explicitly grants Admin, Read, Write, List and
Tagging across its owned SeaweedFS service to reached workloads through sensitive
AWS process slots. It is not a per-bucket or per-service least-privilege grant.
Volume retention defaults to retain. Selecting `retention: 'delete'` destroys the
data volume and all contained data during teardown; the executor does not call
bucket/object deletion APIs separately.

This native route refuses `storageSize` and `storageClassName` with `LOCAL_OBJECT_STORAGE_CONFIGURATION_UNSUPPORTED`, because an ordinary Docker volume does not implement the selected capacity contract. Sized bindings still require qualified capacity semantics or a separately selected supported route. Exact release, original consumer adoption and profile qualification remain separate.

Generated Node bundles now prefer a vendor's ESM `module` entry over legacy `main`, without selecting browser entries. Local host artifact inventory preserves the gateway's actual execution membership so reached object-store dependencies receive their issued bindings.

## Actionable native provider declaration refusals — v0.9 candidate

API admission retains `LOCAL_NATIVE_COMPILER_PHYSICAL_DECLARATION_INVALID` and
names the selected implementation plus missing `context`, `image`, or physical
port/container/volume fields. It reports field names only, before operation CAS
or credential/artifact creation. Complete authored bindings retain their exact
values; no physical inputs are inferred.

Native JetStream retains `LOCAL_JETSTREAM_CONFIGURATION_UNSUPPORTED` and names
`storageSize` as requiring a capacity-backed durable volume. An ordinary Docker
local volume does not implement that selected capacity declaration. The
contributor continues to refuse it before returning an executable contribution.

## Preserve local private-runtime obligations and refuse cancelled Journey steps — v0.9 candidate

An external provider's non-secret `runtimeEnvironment` no longer bypasses its
independent private-runtime requirements. Local workload lowering retains the
existing credential/configuration refusal and exact private database/provider
connection checks before projecting those settings. A mixed declaration that
cannot fulfill these obligations remains `LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED`.

Journey `context.step()` refuses callback entry when the run is cancelled,
including cancellation between queuing the step and entering its callback.
Existing deadline diagnostics and failed-step recording are preserved. This
does not interrupt a callback that has already entered or roll back its effects.

## Conditional local admission and local actor/telemetry selection — v0.9 candidate

Native local admission no longer refuses the whole declared provider set. A
selected implementation is required to be supported only when the application
graph reaches it (a non-provider node declares it, a graph edge or provider
requirement touches it, it is a host or identity provider, or a reached member
depends on it). Unreached unsupported members are pruned from the selected plan
and named in `selection.prunedImplementations`; an unreached member that owns
infrastructure or retained or shared state is refused as
`unreached=ownsInfrastructureOrState` instead of vanishing from a later apply.
`pruneUnreachedApplicationImplementations` and its result types are exported from
`@applik8s/deployment-compiler/implementation-contributions`.

`agenticProfilesWith({ localProviders })` accepts optional `actorRuntime`
(for example `ActorRuntime.local()`) and `observability` (the value
`Observability.local()` returns). Each is bound once, in place of the default
Celld actor runtime and ClickStack observability, so a profile fragment no longer
needs to rebind a slot the pack already bound; strict single assignment for
fragments is unchanged, and the Starter and Developer profiles keep their
defaults.

## Literal callable runtime environment projected for local in-process members — v0.9 candidate

An otherwise in-process member whose callable runtime binding declares only
literal, non-secret environment is admitted again. The selected `local` branch is
read by `applicationCallableRuntimeEnvironment`, and local workload lowering
projects exactly those values into each referencing workload's non-sensitive
environment under the existing reserved-slot and conflict checks
(`LOCAL_RUNTIME_WORKLOAD_ENVIRONMENT_CONFLICT`); the environment resolver never
reads an ambient value for them. Secret references (`secretEnv`, `secretRefs`),
volumes, permissions, readiness dependencies, profile selections, a missing local
target branch, `${...}` installation references and process-control names stay
refused; `LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED` now names the refused part as
`callableRuntime=<detail>`. This readmits the deterministic local payment,
web-search, source-retriever and research-evidence providers when constructed
without injected test hooks.

## Callable runtime projection admission — v0.9 candidate

The earlier blanket refusal of callable runtime bindings is superseded by the
literal local environment support described above. Secret references, volumes,
permissions and other unowned projections remain refused. External runtime-only
members with `configuration.runtimeEnvironment` or `privateRuntime` still refuse
a co-declared callable runtime binding, because those external paths do not own
its projection. Reserved interpreter/loader environment names remain refused.

## Built web generation binding and digest-only external Celld readiness — v0.9 candidate

API local compilation now captures the built web tree once, derives its cache
and private compile key from that snapshot and emits exactly that snapshot. The
experimental `compileApiLocalApplicationRuntime` bridge requires the caller's
`expectedRuntimeSourceIdentity` as a verification precondition and refuses with
`LOCAL_APPLICATION_RUNTIME_SOURCE_CHANGED_DURING_COMPILATION` when it, the
emitted snapshot or the final source observation differ; the issuer drops a
refused compilation instead of reusing it under its key. The external Celld
operator readiness observer now compares an exact bare `sha256:<64 hex>` image
as well as a named immutable reference, keeping UID, exact image, replicas,
service account and current-generation checks. Owned operator installation
still requires a named immutable reference. Original consumer replay remains
separate.

## External identity issuer settings in API-owned local workloads — v0.9 candidate

An external runtime-only provider can now declare the non-secret workload
environment that reaches its existing service under
`configuration.runtimeEnvironment` (literals or typed `config.env(...)`
references, read by `applicationExternalRuntimeEnvironment`). The local issuer
resolves those references only from its typed configuration environment and
refuses an unset one by name; it never reads an ambient value or resolves a
Secret. The local workload that references the provider receives exactly those
names, and only when its dependency edges are that workload's selected
connections. `AgenticStarter.identity` gains an optional
`connection: { publicUrl, adminUrl }`; with an explicit `issuer` it selects an
existing Ory Kratos service as an external identity instead of provisioning
retained Ory infrastructure. The provisioned form is unchanged and remains
refused by local admission. Original-consumer physical qualification and a
genuine running issuer remain separate.

## Native-database-dependent in-process providers in API-owned local admission — v0.9 candidate

`applicationInProcessImplementationDependencies` exposes the dependency edges of
an otherwise in-process member. The issuer admits such a member only when every
edge targets an admitted native `Database.postgres.local` implementation. Its
readiness then follows that database's readiness, and it still owns no resource.
Workload lowering constructs it only when the consuming workload already holds a
selected runtime connection to that exact implementation. No new slot, Secret or
URL is created. A dependency on any other database stays refused by identity.

The fenced executor's implementation-set check previously compared the plan's
order with the dependency (topological) order. It now compares the two sets keyed
by id, so it no longer rejects a valid dependency-ordered cohort. This admits
`Search.postgres` and `Analytics.postgres` over the native database.
Original-consumer physical qualification is still separate.

## In-process providers in API-owned local admission — v0.9 candidate

Native admission now classifies a selected implementation as in-process only by
structure: application lifecycle, no deployment contributor or family, no typed
configuration/credential source, no private database/provider/credential runtime
and no implementation dependency. Such members contribute no resource and keep a
readiness-only requirement across the issuer, workload lowering and the fenced
executor's requirement reconstruction. Every other unclassified member is still
refused with `LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED`, which now names each
refused provider identity, lifecycle and contributor. Source controls pass;
infrastructure-backed, database-dependent and original provider-set physical
qualification remain separate.

## Built web lifetime and existing actor infrastructure — v0.9 candidate

API discovery and compilation select the profile before inferring the web host,
retaining one canonical host identity. Health checks serialize with source
updates; dead process receipts trigger reconciliation even when a listener
recovers quickly. Process invalidation preserves the awaited retirement barrier.
The bounded local-Docker API/Alchemy fixture passed real Vite SSR/page and
authenticated gateway access, web/HTTP process recovery, PostgreSQL/NATS restart,
web-only artifact update, source update and identity-checked teardown.

The maintained Developer assembly accepts a typed `developerActorRuntime`
override with its selected state store. Existing Celld operators use the public
external dependency, including an exact observed digest-only image; no repository
prefix is invented and no external installation is adopted or deleted. Mutable
or malformed images remain invalid. These are owning source/fixture results,
not original application, TanStack Start, Kubernetes or EKS acceptance. Exact
reviewed distribution and original full public Alchemy replay remain separate.

## Portable Drizzle migration identity — v0.9 candidate

Journal-bound v5/v6 migration content remains valid after canonical deployment
JSON reorders object keys. The compiler and validator reconstruct the released
entry field layout explicitly, preserving existing content digests and execution
array order. Changed history values, source/phase order and framework content
remain rejected. Twenty owning controls, compiler/contract types and selected
lint pass. Exact distribution and whole application lifecycle remain separate.

## Selected profile in generated local processes — v0.9 candidate

API-owned local processes now receive `APPLIK8S_PROFILE_VARIANT` from the exact
compiler-selected profile. It is non-secret issued workload data, not a second
provider choice or forwarded host environment. Cloned/unissued workload data
remains refused. This closes a generated-constructor prerequisite while leaving
unsupported provider, credential and infrastructure checks intact. Source
controls pass; real constructor/lifecycle and original provider-set qualification
remain separate.

## Private provider migration membership — v0.9 candidate

Private runtime PostgreSQL slots participate in migration ordering through their
existing selected connection identities, even though they are not authored graph
nodes. Only exact selected slots are admitted. Their workloads wait on migrations
for the matching physical database authority, with required model coverage and
foreign/duplicate checks preserved. No provider, credential or execution rights
are granted by this membership. Four selected source controls, source/test lint,
compiler types and inventory pass. Exact distribution and the original application
rerun remain pending.

## Actual local web artifact — v0.9 candidate

Local ApplicationHost lowering now retains the actual Vite server build rather
than omitting it. Browser assets retain their layout relative to server files.
The generated launch boundary verifies captured bytes and imports the original
server entrypoint; it does not replace application routes with a framework-only
host. Web changes invalidate API compiler caching and receive a distinct private
output identity. The new runtime-source identity bridge is supported preview and
experimental, not an application authoring API. Overlapping final server/browser
inventories share only exact path/bytes/hash matches; conflicting or duplicate
entries remain errors. Eleven owning artifact/maturity controls include an actual
Vite browser/SSR build, captured authored readiness/page/asset serving and awaited
test process exit. Source/test lint, compiler/server types and inventory pass.
This is bounded Vite qualification, not TanStack Start or original whole-lifetime
acceptance. Exact distribution and API-owned application lifecycle remain open.

## Selected local schedule state — v0.9 candidate

Local schedule-control emission validates the existing selected PostgreSQL
runtime connection rather than requiring or fabricating a Kubernetes Secret.
The generated process retains its exact database-consumer membership and
`APPLIK8S_SCHEDULE_DATABASE_URL` slot for the API-owned Alchemy lifecycle to
hydrate. Kubernetes emission still enforces its Secret projection. The selected
compiler regression, owning types and contract inventory pass; original-consumer
startup qualification remains pending.

## Selected private identity admission — v0.9 candidate

Reactive query gateways accept profiled private IdentityProvider declarations
without constructing them during authoring. Their generated admission uses the
existing selected runtime constructor, exact credential mounts, readiness and
shutdown cleanup shared with other managed workloads. Concrete branches preserve
their callback path. Compiler callback shorthand retains authored source positions.
Installed-consumer compilation and real authentication qualification remain open.

Local reactive PostgreSQL connections use the existing selected provider runtime
slots instead of fabricated Kubernetes Secret projections. Kubernetes emission
retains its Secret/namespace checks. Promoted query registration distinguishes
the declared logical database from its physical provider database, validates the
original selection digest and rebinds its source/digest to the same model's
registered physical authority. Application syntax is unchanged.

## Selected Drizzle execution — v0.9 candidate

Managed Kubernetes database declarations with genuine Drizzle journals lower to
the existing selected migration executor and private connection projection, not
an ordinary psql Job. Ordered supplemental sources retain their declared place
between exact journal prefixes. The executor bounds each Drizzle snapshot without
rewriting the original journal, reobserves committed progress and converges the
complete phase sequence under one deployment lease and one captured connection.
Original failures survive snapshot/session cleanup failures, including falsy
rejections. A failed/unknown phase is not automatically retried. The production
Local native backend now accepts the exact v1alpha6 ordered-source artifact under
the API-owned persisted fresh-activated frontier. It preserves genuine journal
prefixes, supplemental source order and digests, adoption and framework phases,
and migration readiness before application processes. The native adapter rechecks
the same current claim and fresh authority before each connection frontier.
Missing, retained, stale, mismatched or already-Ready authority refuses before
new migration effects. Unchanged same-root recovery reuses the completed migration
resource; this change does not enable stopped-root adoption or retained activation.
Neutral source and adapter regressions do not qualify an original application or
real database startup. The Kubernetes path and private-data grants are unchanged.

## Installed application discovery — v0.9 candidate

Node application discovery reuses the deployment runtime's vendor-resolution
boundary. Unrelated dependencies remain anchored to their installed Node
entrypoint, preserving relative UMD/CommonJS requires, while framework and
provider-author modules retain one instrumented framework instance. This fixes
the discovery failure exposed by the strict wire parser dependency without a
parser-specific alias or installed-package patch. Source regression and exact
consumer artifact qualification remain distinct.
Built-ins, aliases and explicit non-file externals retain their Node/resolver
identity rather than becoming fabricated filesystem URLs.

## Native operation controller safety — v0.9 candidate

The private application-stack runtime retains only its selected Alchemy provider
layer across newly compiled complete desired programs. Alchemy continues to own
planning, output hydration and dependency-ordered teardown. Its local-provider
registry is not reconstructed on every apply or replaced by a supervisor map.
This is source-level lifecycle work, not public activation: full compiler-owned
process/configuration lowering, controller integration and physical recovery are
still required, as is concrete provider fencing of every effect/finalizer.

Private admitted deployment methods now share their selected Alchemy runtime
scope across awaited steps instead of retiring scoped resources after each
step. The runner is revoked and scope retirement finishes before lease release;
unfinished steps cannot report success, and retirement failures do not conceal
the operation's failure. This is not persistent application-process ownership
or public local activation; those remain unqualified. Runtime retirement is
inside the admitted attempt, before terminal receipt persistence: failed
retirement/unfinished work remains unknown and is not silently redispatched.

The API-owned atomic claim joins timer and explicit lease renewal into one
in-flight write. Terminal success/failure stops new renewal, waits for any
outstanding renewal, preserves loss of authority and then retires the claim.
Distinct operation, renewal and retirement failures are retained together,
including falsy rejections; rethrowing the same cause does not duplicate it. This
does not activate the still-blocked whole-application local lifecycle.

The shared deployment runner also preserves falsy and combined failures for
owned/borrowed/operational leases, catches synchronous timer-renewal throws and
retains drain-before-release ordering. Borrowed claims are never released by
that runner; lease object identity and issuance are unchanged.

Operational lease retirement now also joins a pending explicitly requested
heartbeat before SQL release/store close. Concurrent calls share one renewal
and retirement; new renewal/currentness/write requests are refused during
retirement, with all observed drain/release/close failures retained.
Currentness also checks retirement after its asynchronous store observation,
preventing an earlier read from granting authority after the handle retires.

The configured private controller connects fresh native-provider dispatch to
the existing API-owned atomic claim and borrowed Alchemy execution path. Source
coordinates are captured before asynchronous setup; failed authority setup
closes storage. Pending/interrupted results remain unknown across restart;
exact ready replay does not redispatch. Admission persists only its existing
blocked record and the HTTP surface offers no execution action.

Ordinary local startup remains deliberately fail-closed: a fresh blocked marker
does not execute providers, and ready native state cannot authorize an
independently leased generic supervisor. Full application lifecycle convergence,
owned local storage, retained migration and real provider qualification remain
separate. The complete source batch passes113 tests with two existing skips,
plus affected server/CLI/client/daemon types. These use disposable operation
storage, loopback fixtures and inert provider seams, not live provider authority.

Public documentation and two neutral fixtures no longer name private consumers
or a private test-account organization. That hygiene does not change runtime
provider/retention contracts or qualify new package artifacts.

## S3 object integrity — v0.9 candidate

Immutable retry adoption and upload-completion metadata now verify stored bytes
through an ETag-pinned streaming read. Matching caller-supplied SHA metadata is
not sufficient. Identity/header changes, truncated or oversized bodies, missing
proof and denied reads fail closed. Mutable PUT byte buffers are snapshotted
before hashing. No object API, permission grant or conflict-code expansion is
introduced. The original source fails all three causal regressions; the corrected
41-case S3/gateway/authoring batch and affected S3 type unit pass. Independent
source review and changed-package/provider qualification remain separate; no
live object access is implied by this source correction.

The independent review's cancellation finding is accepted: best-effort cleanup
cannot delay an already established integrity failure. Pending and rejected
cancellation controls preserve the primary error and release the reader lock;
the pending control fails against the earlier frozen correction. This does not
establish a network/read timeout or guarantee transport cleanup completion.

## Generated container input names — v0.9 candidate

Container emission now uses each validated input's lexical filename for source,
migration SQL, maps and retained payloads, while canonical paths remain the
read/copy authority. A later caller-option value cannot substitute an unvalidated
source-map filename into the Dockerfile. Existing artifact tests and affected
types pass; no image build or provider qualification is implied.

Packed-runtime internals now express the producer's existing all-present or
all-absent map metadata relationship. Container metadata construction and path
iteration no longer require non-null assertions; emitted payload format and
metadata ordering remain unchanged. The map and no-map offline cases pass.

## Native model identity snapshots — v0.9 candidate

Direct native-model `get`, `find` and `require` now recover logical identities
from the returned row through the model's existing identity schema. Numeric
identities no longer emerge as string transport references; valid string and
UUID identities retain their types. Malformed identities fail schema validation.
The row's spec is captured once for both validation and the returned value,
preventing accessor substitution from producing an inconsistent snapshot.
Wire lookup encoding, authorization, insert/default-ID behavior and provider
selection are unchanged. Source regressions and types pass; changed-package and
real-provider qualification remain separate.

## Existing contract type hygiene

Event and batch registration now pass their already-typed options/handlers to
the existing generic registrars without four unnecessary `never` assertions.
The public overload boundary remains, complete emitted reactive JavaScript is
byte-identical, and the owning type unit passes. This adds no runtime input
validation, authority or handler behavior change.

Three redundant outer deployment-serialization assertions are removed by
reusing the existing generic normalizer's return type. Complete emitted
JavaScript is byte-identical and the owning type unit passes. The existing
generic reconstruction boundary remains; these already-annotated sites do not
reduce the global audit count or add schema validation.

Selected-agent provider configuration now narrows the existing materializer's
object result instead of asserting its output, removing three assertions while
retaining canonical profile policy and the selected execution binding. Existing
installation-bound and retained-policy tests also check input immutability.
All 12 owning configuration/generation/pipeline cases and affected compiler
types pass. This remains compiler-owned data, not hostile-object admission;
Secret authority, public input signatures and provider selection are unchanged.

Vite rollback tests now use the plugin's actual public hook interface, not an
unknown/structural override. Projection signal fields, normalized retries and
index-provider references use their existing contract types without literal
assertions. Five audit findings are removed with identical emitted JavaScript,
no runtime/authority change and no checker or file waiver. The complete audit
had 537 findings at the reviewed `da5f3e51` checkpoint; subsequent scoped cleanup
has reduced it to 471 and full-release hygiene remains open. Two retained
generic/unstructured indexing assertions now have individual ownership and
validation-limit explanations; they were documented, not removed or converted
into runtime guarantees. Further Vite callers
and projection rebuild checkpoints also use their actual existing contracts,
removing ten more assertions with identical emitted JavaScript. Eight were
already within an existing test annotation, so audit counts are not inflated.
Stream-to-model command registration also checks that declared model, transport,
CRUD kind and member name match the registered mutation binding. Contradictory
metadata is rejected rather than cast into a graph command. Valid create/update/
delete and their canonical/runtime identities remain supported. This is a narrow
registration invariant, not a new authorization issuer or cross-app grant.
The member check uses the owning model's existing public-command graph metadata
and the registered handler identity. Self-consistent delete/update metadata
cannot be paired with a create command; valid canonical/runtime aliases remain.

## Migration source and disposable-executor compatibility

The v6 source contract can describe ordered supplemental SQL alongside a genuine
Drizzle journal using the existing declaration. It preserves source ownership,
order and phase digests, emits exact phase artifacts and rejects unknown or
crossed preparation/completion history. Existing v5 SQL remains byte-identical.
V6 is source-only: deployment and disposable execution reject it before mutation
or allocation until its executor implementation is explicitly enabled and
qualified. This is not live retained-migration or changed-package acceptance.
The source-only planner also rejects after-framework preparations before
adoption/framework completion. Generated adoption SQL requires exact preexisting
adoption when framework history is already present, rather than repairing a
phase-order violation through new inserts. Legitimate replay and v5 byte
compatibility remain covered by pure/emission controls; no v6 SQL has executed.

Drizzle v7 journals may contain sparse, monotonically increasing indices. Source
admission preserves their array order, timestamps, tags and hashes rather than
requiring renumbered history. Duplicate, decreasing and invalid indices remain
rejected. Fresh Agentic Start templates declare their unchanged catalog seed in
the existing `afterFramework` lane, outside the journal-owned SQL directory.
This template layout is not a retained application's source-history migration.

The disposable PostgreSQL executor accepts exact compiler-emitted v5 adoption
and supplemental SQL alongside framework SQL. Pending history runs through the
pinned Drizzle migrator; the existing retained-phase planner selects each next
phase from actual database observations. Drizzle history is never duplicated into
native application receipts. Custody corruption denies completion/replay, and
application operations cannot mutate adoption tables. Missing or altered phase
bytes, or a missing explicit source-owned baseline, fail before engine allocation.
Earlier non-journal constructors retain their ordinary execution path. These
disposable checks do not qualify managed deployment or private retained data.

Run/source/provider admission is revalidated after awaited observations and
immediately before pending Drizzle SQL, acknowledgements and subsequent mutation
phases. A lease that expires during observation cannot start new source work or
advance the disposable prefix. Owning regressions prove denial and unchanged
state through engine reopen. Root SQL symlinks/directories are rejected instead
of disappearing from journal inventory; unsupported supplemental ordering errors
explicitly prohibit journal rewriting or unsafe phase relocation.

## Standalone declaration boundaries

Core now declares the portable Typetainer dependency used by its public container
recipe types. Migration participant metadata is shared through deployment
contracts, preserving existing processor-runtime type exports while removing the
compiler's declaration-only dependency on the authoring package. The supported
shared metadata exports are classified preview/experimental. Runtime behavior
and migration authority remain unchanged.
Portable object references no longer pull Kubernetes SDK declarations into Core.
Optional deployment metadata declarations support either strict optional-property
mode while retaining the existing JSON-value constraint.

## Retained Drizzle migration adoption

Selected PostgreSQL providers can now adopt an existing Drizzle v7 migration
ledger without replaying its committed prefix. The compiler admits only the
exact journal-owned root SQL set, emits versioned source provenance, and keeps
Drizzle execution, durable provenance adoption, and Applik8s framework SQL as
three separately observed phases. Execution requires the existing selected
graph/plan/requirements authority, re-verifies source bytes immediately before
use, performs at most one phase per reconcile, and never retries an unknown
provider outcome. Unknown, reordered, partially forged, or mixed histories fail
closed. Nested migration authorities remain separate; unjournaled root SQL must
be explicitly dispositioned by the application.

The retained executor currently supports explicit password authentication with
TLS and GSS encryption disabled. Requested encrypted or certificate-based
connections fail before database effects. Its libpq path requires PostgreSQL 16
or newer for the password-method admission control; IPv6 endpoints retain their
exact host and port in both installed clients.

The existing Alchemy file lease now persists an in-flight fence until its owned
operation retires. A renewal failure or expired timestamp cannot admit another
writer while SQL is pending. Unexpected process loss retains that fence and
blocks automatic takeover; recovery requires proof that the original work
retired. These source controls still require independent review and original
retained-application qualification.

## External local Valkey ownership

Local planning preserves `IndexStore.valkey({ provision: false, host, port })` as an external dependency and carries its selected host, port and declared host Secret to generated readers/writers. It no longer creates a Valkey container or volume for that binding. Every selected named cache and alias receives its qualified reader projection and password-source admission. Conventional writer/rebuild variables follow the declared projection provider; multiple writer authorities are rejected instead of selecting graph order. Missing connections, missing password sources and contradictory runtime projections fail before startup. Owned local Alchemy lifecycle and retained handoff qualification remain separate.

## Generated model authorization receipt carriers

Source-bound model send/execution preserve a supplied authorization receipt into the existing durable envelope/kernel. Protected execution without its required pre-commit revalidator fails closed instead of silently becoming receipt-free. No public signature, authority issuer or transport is added.

- Generated model command resolution now requires the command binding and
  composition to share their private source scope. Identical application, model
  and handler names cannot admit another application's executable. Current
  materialization and beforeCommit replacements retain legitimate ownership;
  stale compositions fail closed. No public signature or graph format changes.

- Public qualified Drizzle compilation now checks the same authored model query
  and GET route against managed and external PostgreSQL selections, including
  selected source authority/digest and cross-namespace Secret refusal. The
  existing implemented-test runner executes these full compilation cases in
  separate workers and preserves the multi-database migration prerequisite case.
  These checks prove compilation; selected database execution and restart remain
  separate integration gates.

- Generated command processors now join one shutdown promise across SIGTERM and
  SIGINT, preserving unfinished and failed drain outcomes instead of exiting
  successfully on the second signal. Shutdown also removes a final heartbeat
  written by an admitted relay iteration. Owning generated NATS and AWS runtime
  regressions cover both signal orders and failed drains. Retained writer
  restart inhibition, migration orchestration and physical recovery remain open.

- Candidate Kubernetes migration ordering connects each generated workload's
  existing database-consumer membership to its exact migration Jobs, including
  co-located artifact members. Independent migration Jobs do not depend on an
  arbitrary first same-namespace Job. Required Jobs in a foreign namespace and
  missing or ambiguous membership fail compilation. This orders new workload
  materialization; it does not stop retained writers or grant migration authority.
  Complete combined-source qualification/review, maintained integration, exact
  cohort replay and physical recovery remain open.

- Selected PostgreSQL lowering now carries portable Drizzle query source,
  authority and canonical digest with the selected model/database connection,
  including query-batch digest pins. Conflicting authored sources, connections
  and digests are rejected; the authored graph remains immutable. Exported GET
  queries retain their inferred HTTP receiver while explicit query publication
  uses the public gateway; competing HTTP routes still fail. Public compiler
  fixtures provide explicit database/EventLog bindings, and the existing bounded
  reactive runner includes literal parameterized cases. Its ordinary gateway
  byte ceiling is reconciled to the measured current support baseline with less
  than3KiB growth headroom. Independent source review, exact artifact consumption
  and real database/command/query/restart qualification remain required.

- Unreleased native migration participant candidate reuses canonical operation
  registration, signed administrative admission and owning command transactions.
  Canonical authorization observation writes now follow nested/concurrent owning
  transaction context and roll back with it. Versioned source fingerprints retain
  PostgreSQL timestamp/numeric/binary precision and normalize interval/float
  session formats before every source read. Migration-only OCI inputs cover
  pinned Node/PostgreSQL image identities and exact executable/SQL bytes without
  package installation. The managed v1alpha4 snapshot workload projects three explicit
  private admission/context bindings and calls that same phase after ordinary
  psql preparation exits. Original facts use the existing typed event/outbox
  with an opaque phase/registration-bound source, exact private bytes and held
  publication disposition consumed by the owning relay. Real emitted private
  request operations qualify known-pending identity/key/content recovery and
  unsupported outcome refusal. Optional exact-row retirement requires successful
  result/fact/archive correspondence and current authority, with atomic deletion,
  marker, corruption refusal and reopen. Recovery compares and persists the
  compiler-registered event definition; an unchanged ID with a different name or
  version refuses atomically. The one typed lazy operations-list declaration,
  explicit v2 mapping/private request and v4 artifact now connect bounded complete
  table observation and multiple owning operations in one transaction. Plain
  rows archive exact server-rendered text/current successful result correspondence
  in existing private history without fabricating events. RLS-filtered, unlisted,
  changed, over-budget or conflicting data refuses. Structured table retirement
  now connects exact owner/catalog/dependency pins and compiler-protected current
  tables to the same transaction, bounded exclusive locks, RESTRICT-only drops,
  private structural/table/final markers and fresh-authority absent-table replay.
  Late failure/revocation rolls back all effects. Physical writer stop/drain and
  retained outcomes must precede live recovery; the current Job does not establish
  that orchestration guarantee. These remain mutable source candidates,
  not an independently reviewed release, arbitrary afterFramework retirement,
  live image/PostgreSQL qualification or exact downstream integration.

- Candidate private historical migration transport now preserves original
  parameter-free multi-command Drizzle chunks through PGlite's maintained
  simple-query path, returning actual driver results without splitting SQL or
  changing parameterized ledger operations. Restricted role and all-pending
  transaction remain; actual late-error/private-schema rollback, retained prefix
  and exact-byte recovery/reopen regressions qualify the owning boundary.
  Independent source review, maintained receive, coherent artifacts and original
  consumer replay remain required; no deployed PostgreSQL/process claim.

- Candidate disposable pre-native qualification extends the existing private
  runtime with an explicit source-bound Drizzle0.45.2 prefix, observed ledger
  evidence and atomic history adoption. Baseline execution is not native
  completion or external deployment import; generated native handlers and
  completion receipts remain denied until the complete admitted transition.
  Restricted migration roles survive emitted commits and restore on failure;
  application handlers cannot forge native history. Default native/authority
  lanes remain supported. Observed historical ledger/adopted-prefix custody is
  checked before and after native SQL, together with the complete admitted target
  source/framework history. Retained observation/reopen/verification refuse bad
  custody without forgetting prior completion. Lawful never-completed partial
  source and enum-preparation failures retain exact-byte retry recovery;
  inconsistent committed effects cannot advance readiness/digest or receive
  successful transition authority. Independent
  review, maintained receive, exact package
  consumption, original retained replay and real PostgreSQL recovery remain open.

- Candidate disposable PostgreSQL selected-provider admission authenticates live
  builder-issued assembly plans and graph/binding correspondence through the
  existing private owner/generation registry. The explicit implementation lane
  preserves the legacy profile-only lane; copied, stale, mutated, cross-owner,
  wrong-binding and expired/revoked inputs fail before engine allocation.
  Successor candidate revokes the shared generation on detected projection
  mutation, preserving sibling/capability refusal after byte restoration and
  fresh owner recovery; canonical public inventory is generator-derived.
  Independent review, maintained receive and exact original consumer replay
  remain required; this does not grant a physical deployment or service effect.

- The existing local public pipeline regression now verifies its actual emitted
  provider-native migration and reads the exact bundle through the maintained
  CLI byte/provider validator. The original extraction proposal is historical;
  admitted provider execution and retained handoff remain open.

- Agentic Starter migration options reuse the public database binding type,
  including the optional `afterFramework` committed-SQL lane. The existing
  profile passes this declaration to the same selected database unchanged;
  no new migration executor, provider or retained-state authority is introduced.
  Exact consumer adoption and real nonempty conversion remain required.

- Candidate Celld selected-state lowering reuses explicit provider alias authority
  for default and named ObjectStorage bindings. Literal and deferred dependency
  provenance resolve to one physical owner; conflicting plans, missing/cyclic
  aliases and independent stores still fail closed. Exact artifact consumption
  and the original selected public deployment plan remain required.

- Candidate SMTP advisory follow-through pins Nodemailer 10.0.12 after checking
  the complete current advisory set. Real dependency regressions cover quoted
  recipient comments reaching the envelope and bounded malformed-header parsing.
  Node compatibility, typed binding, TLS policy, Secret resolution and durable
  uncertainty remain unchanged. Exact supplier/consumer security qualification
  remains required; no live delivery or package publication is claimed.

- Candidate native relational migrations support an optional committed-SQL
  `migrations.afterFramework` lane through the existing selected database binding,
  loader, advisory lease, history and transaction/preparation machinery. Ordinary
  declarations preserve their exact SQL/history/digests. Phase-bound after-source
  digests reject applied phase drift; ambiguous keys and same-authority source
  disagreement fail closed. Phase-bearing artifacts use explicit v1alpha2
  contracts, not a silent v1 reinterpretation. Independent review, maintained
  receive, coherent exact consumption and real PostgreSQL/retained recovery
  remain open; no bootstrap or physical migration is claimed.

- Candidate SMTP dependency hardening pins Nodemailer 10.0.2 and the existing
  workspace YAML override to 4.3.2. The SMTP adapter requires Node 20 or newer;
  its typed binding, TLS policy, Secret resolution and durable uncertainty
  contract remain unchanged. Cached-address TLS identity isolation has a
  domain-neutral regression. Independent review, maintained receive, coherent
  exact-artifact consumption and the original consumer security/journey checks
  remain required; no package publication or live SMTP acceptance is claimed.

- Candidate private local compiler admission retains explicitly selected
  external provider bindings, including `ContainerRegistry.local()`, alongside
  native PostgreSQL in its graph and readiness record. External bindings add
  no owned Alchemy resource. The operation remains blocked pending released
  source transfer, one complete local lifecycle authority and original journey
  evidence; this is not external readiness or a public startup path.

- Candidate typed JetStream server configuration reuses the existing
  `ApplicationProviderConfigString` and selected-graph materialization path for
  `EventLog.jetStream({ servers })`. Required `config.env(...)` sources remain
  unresolved in authored graphs/plans, fail closed when missing, and reach
  runtime/deployment consumers only as concrete credential-free strings. One
  validator now covers constructor, token, raw/default and profile admission;
  selected profiles preserve the active branch's complete ordered server array
  in the command-processor runtime. Portable installation references remain
  symbolic for TypeKro while direct/local execution fails closed until they are
  concrete. Direct runtime environment/default admission and the shared generated
  publisher/processor/lakehouse reader and native Stream validator reject both portable CEL and serialized TypeKro
  markers before adapter construction or provider connection, including mixed
  arrays and configuration materialized to a marker. Lakehouse admission precedes
  storage construction; AWS/Kinesis stays independent of NATS. Concrete arrays preserve
  exact order and endpoints. Local planning for `provision: false` preserves an exact external
  binding instead of substituting a managed NATS container; application-owned
  external streams require an admitted Alchemy lifecycle. No constructor,
  runtime, compiler fallback or ambient environment lookup was added.
  Independent review, maintained receive, exact artifact consumption and the
  original consumer replay remain required.

- Candidate workflow selected-profile convergence reuses compiler-private
  application assembly authority when a worker's private provider effects have
  already selected one exact branch. WorkflowEngine and callable-provider
  selectors, including callable runtime branch lowering, receive the same
  literal profile. Unselected graphs preserve their authored dynamic selector;
  missing authority, branch disagreement and incompatible selectors fail
  closed. Independent review, maintained receive, exact cohort adoption and the
  original consumer replay remain required.

- Candidate Agentic Start local object-storage injection reuses the existing
  typed `ObjectStorage` binding in `localProviders.objects`. The selected local
  profile and Celld state-store dependency share that exact owned or external
  implementation; omitting it preserves Starter storage. Source-level profile
  and graph qualification does not establish local Alchemy execution, service
  launch, retained migration or the original journey.

- Candidate compiler WIT handoff reads the already-emitted canonical WIT
  artifact through Node and supplies those exact bytes to ComponentizeJS. The
  public `witPath`, retained file and digest remain unchanged while compilation
  no longer depends on the dependency reopening an absolute workspace path.
  Source review passed; maintained receive, exact cohort consumption and the
  original consumer replay remain required.
- Candidate local object-storage ownership repair preserves an authored
  external S3 connection and its declared host-Secret projections instead of
  creating MinIO. It reuses the existing environment lowerer, diagnoses missing
  required credentials or contradictory projections, and omits disabled
  storage readiness. Task/rebuild consumers preserve optional connection fields
  and existing per-store activation; generated S3 initialization is deferred until
  an enabled operation, so inactive workers need no storage configuration.
  Owned concrete storage remains blocked without its
  admitted local Alchemy binding. Legacy raw graph migration, independent
  review, maintained receive, exact artifacts and original runtime/recovery
  qualification remain distinct gates; no local lifecycle convergence is claimed.
- Candidate deterministic native-operation test runtime executes an
  application's actual promoted-model function under the maintained client,
  edit-context and managed-effect authorities. Serialized invocations retain one
  replay-stable command envelope and atomically commit or discard staged rows
  and schema-validated typed events. This is source-test evidence only; exact
  package adoption and the original provider-backed consumer journey remain
  required.

- Candidate external JetStream stream ownership: `EventLog.jetStream(...)` now
  separates the compatibility `provision` switch for the NATS server from an
  explicit `streamOwnership` policy. Existing `provision: false` bindings remain
  external and verify-only. An explicitly application-owned stream lowers from
  the selected implementation plan to one native Alchemy JetStream resource,
  uses compiler-issued graph/profile and complete apply/readiness requirements,
  supports explicit physical connection and typed Secret bindings for injected
  installations, preserves retained ownership identity, refuses cold adoption or
  a foreign same-name replacement, and deletes only its own stream when the
  selected removal policy is `delete`. The legacy supervisor-owned local NATS
  route is unchanged and remains explicitly non-converged pending its separate
  versioned handoff. Independent source review, exact maintained adoption, and
  physical restart/cleanup evidence remain release gates.

- Celld binding reconciliation candidate reuses the existing cluster/registry
  authoring and explicit external-operator connection path. Current qualification,
  independent review, exact consumption and retained handoff remain open.
  Supported selection, external ownership and current routing limits are documented
  in [Celld provider bindings](docs/celld-provider-bindings.md). Bounded proxy
  observation fails closed before network access because installed proxy agents
  cannot cancel pending handshakes; the existing unbounded CLI route is preserved.

- Candidate published TypeKro0.43 adoption: all ten direct pins and the optional
  Celld operator peer (`>=0.43.0 <0.44.0`) select merged/released PR261 together.
  Public archive identity and all member bytes match the independently reviewed
  upstream source. Existing qualification checks its export/planning/admission
  contracts. This supersedes the private0.41 adoption described below; no private
  provider adapter, patch or replacement ClickHouse implementation is introduced.
  Exact Applik8s review/packing, consumer adoption and the original service/recovery
  journey remain required; supplier CI/publication alone does not qualify E0.

- Candidate current-upstream TypeKro adoption: all direct consumer pins select
  0.41.1 and the optional Celld operator peer selects the qualified0.41 line.
  Public qualification checks every direct pin, the peer bound and effect-hook
  export in addition to existing direct/KRO artifact and singleton contracts.
  Exact reviewed source-built supplier artifacts are required; published0.41.1
  alone lacks the pending generic corrections. Source review, downstream exact
  adoption and physical service/recovery qualification remain release gates.
  Packed Starter qualification preserves explicit-context rejection without
  assuming compilation progress precedes that diagnostic.

- Candidate Vite typed configuration: Vite and TanStack Start forward explicit
  non-secret configuration to the existing isolated selected-profile discovery.
  Authored configuration bindings materialize without ambient fallback; missing
  inputs fail closed. Exact adoption and the original consumer build remain
  release gates; this does not establish physical provider readiness.

- Candidate configured Ory issuer: the existing Starter identity constructor and
  typed identity infrastructure accept `config.env(...)` string bindings. Selected
  graph lowering projects the materialized infrastructure instead of restoring
  unresolved semantic metadata. Missing/unsafe resolved issuers fail closed;
  callbacks and owned/injected lifecycle remain unchanged. Exact adoption and
  physical authentication/recovery remain required.

- Candidate selected Ory runtime connection: Kubernetes application hosts and
  typed HTTP workloads receive Kratos public/admin coordinates and the explicit
  issuer from their selected typed installation. Owned and injected installations
  share connection projection without changing lifecycle ownership. The existing
  `AgenticStarter.identity` constructor accepts `issuer`; missing Kubernetes
  issuer fails before deployment. Local projection remains unchanged.
  Dedicated identity also connects its existing explicit issuer to Kratos while
  preserving the Hydra binding.
  Source review, exact adoption and physical authentication/recovery remain required.

- Candidate OAuth resource identity evidence: the existing opaque-token
  validator now also supplies verified facts for generated canonical authority
  admission through `IdentityProvider.fromEvidence`. Explicit issuer binding,
  header bounds, active state, expiry, audience and scopes share one validator
  with existing canonical resource admission. Scopes do not mint grants;
  provider outage does not become anonymous admission. Exact consumer adoption
  and real validating connection/recovery remain required.

- Candidate Developer identity selection: the maintained explicit identity
  callback pattern now applies to Developer in compatibility and selected
  assembly paths. Provider-evidence mode, canonical database dependency,
  optional/HTTP callbacks and owned versus injected lifecycle are preserved.
  Omission retains credential-free admission; rejected explicit configuration
  cannot fall back. Exact consumption and a validating service connection remain
  required. The Starter identity regression now checks its existing complete
  typed Ory platform selection instead of an obsolete local Docker fixture.

- Candidate required identity admission: the credential-free Agentic provider
  rejects explicit Authorization credentials before workspace lookup/bootstrap
  and receipt-progress admission, consistently with optional admission. Existing
  credential-free requests retain their selected identity and workspace rules.
  Exact consumption and original cross-service authentication remain open.

- Candidate selected payment credentials: the compiler reuses the neutral
  callable-runtime environment resolver for generated host credentials and
  consumer placement. Inactive installation fields create no payment Secret;
  matching bindings emit only their referenced keys into their own workloads.
  Generation and placement share selected-profile authority even when legacy
  installation fields differ, including local startup and rebuild. Legacy Stripe projection
  remains compatible. Exact consumption and public deployment remain required.

- Candidate registry discovery: application labels and workload images distinguish
  registry installations from storage dependencies with incidental registry names.
  Legacy unlabelled workloads and actual registry images remain consequential;
  desired identities, signed observations and adoption/migration fences are unchanged.
  Exact consumer replay and physical qualification remain required.

- Candidate v0.9 registry origin configuration: existing `config.env(...)` string
  sources now reach injected registry origins and owned TypeKro Harbor exposure
  through the selected plan. Unresolved configuration fails before endpoint/TLS
  resolution; the shared origin codec rejects credentials and non-origin URL
  components while preserving canonical authority. Lifecycle and discovery remain
  unchanged. Exact adoption and physical service bootstrap remain open.

- Candidate v0.9 owned Harbor bootstrap: `HarborInstallation.typekro` accepts
  explicit generated credential ownership and lowers it into existing retained
  Alchemy Secret resources before the installation. Passwords and bcrypt entries
  are generated together without host commands; fixed-length component keys keep
  the official chart protocol separate from password entropy requirements.
  Token-inferred ObjectStorage dependencies connect an exact selected Rook claim
  through its TypeKro credential projection to the installation. Explicit existing
  S3/RGW Secret references remain supported without lifecycle ownership. Selected
  storage authority cannot be redirected through chart overrides. Host-password
  rotation updates derived bcrypt/template values together and preserves unrelated
  retained random keys; retained protocol/credential mismatches fail closed.
  Complete public-path qualification, independent review, exact downstream
  consumption and physical service/rotation/recovery qualification are open.

- v0.9: Managed AI gateways retain upstream backend keys at their infrastructure boundary. Deployment access and selected-agent bootstrap no longer require those keys in application callers; external backend projections remain exact. Original public startup and retained qualification remain open.

- Compiler AI credential provisioning follows the selected concrete binding's
  Secret name, key and namespace. An unrelated installation inference field no
  longer creates a host-environment Secret for a credential-free override.
  Concrete generated workloads retain their model-specific credential references;
  the explicit legacy selector keeps its compatibility projection. Exact consumer
  adoption and original service startup remain required qualification.

- The existing physical Harbor probe uses an explicitly supplied installation
  origin for its publisher, preserving the same project and node pull alias.
  Invalid origins fail before publication; omitted origins retain the node-address
  route. This test-only change does not qualify physical image delivery.

- The CLI preliminary profile check reuses trusted isolated discovery instead
  of a second full operator compilation. It preserves selected host/family
  dispatch, explicit instance/configuration inputs and fail-closed errors.
  Final production compilation and retained deployment authority are unchanged.
  Exact downstream full-plan and runtime qualification remain required.

- Registry `publishHost`/`pullHost` fields now accept the existing typed
  `config.env(...)` string bindings. Selected implementation materialization
  supplies the host before resolution; unresolved, non-string or Secret host
  sources fail closed. Existing literals, omitted publish-host behavior and
  external installation lifecycle stay compatible. Exact downstream adoption,
  physical connectivity, publication and private node pull remain required.

- Portable deployment SHA-256 now uses one padded byte buffer rather than a
  growing JavaScript number array. Large artifact and authority-plan validation
  keeps the same digest and historical Unicode encoding with less heap pressure.
  A constrained Node regression covers the original allocation failure; full
  consumer Alchemy preparation and separate-service acceptance remain open.

- Direct Rook object-storage claims now honor explicit provider retention in
  their selected Alchemy lifecycle. A retained claim also keeps its owned
  workload namespace through existing namespace lifecycle lowering. Explicit
  delete and legacy direct S3 configurations without retention keep claim
  cleanup behavior. This does not change the injected bucket StorageClass or
  prove physical Ceph, deletion, recovery or retained adoption.

- `agenticProfilesWith({ developerObjects })` accepts an existing typed
  ObjectStorage implementation for the target-free Developer assembly. Its
  qualified and default object bindings and Celld state store share that exact
  implementation. Starter history, Starter actors and local actors keep their
  original storage; compatibility installation profiles are unchanged. Rook/Ceph
  claims and external RGW connections use the existing constructors. This source
  extension does not establish physical Ceph readiness or retained migration.

- A default Kubernetes `applik8s plan` now compiles into a fresh owned retained
  run while consulting the configured deployed output for any prior migration
  source. Repeated or failed plans cannot count stale generated workloads from
  another plan against the current run's 700 MiB inventory. Existing retained
  output stays available; effectful deploy generation handoff remains open.

- An authorized HelmRelease create can now renew its infrastructure receipt
  through freshly verified chart children in Flux inventory. It checks release
  readiness, exact child identity and digest, and Helm ownership before signing
  the children into the next observation. The selected TypeKro-owned Harbor
  graph then installed Harbor, created a private project, published an immutable
  digest, and proved a private Kubernetes node pull on a disposable cluster.
  A typed Harbor `pullHost` projects the same installation endpoint to a
  node-visible host while retaining its scheme and port. Retained storage,
  production TLS, exact downstream adoption and migration remain open.

- The generated Celld runtime image now gives its non-root deploy process
  explicit read permission on the Worker, Wrangler configuration and runtime
  manifest, independent of restrictive source-file permissions. The corrected
  disposable lifecycle replay passed; retained migration remains open.

- A signed PVC delete may now be renewed through verified Terminating state
  while its Deployment drains the claim. The receipt carries only observation
  continuity for that prior delete and cannot issue a second effect on the same
  PVC. The closed graph codec now round-trips that signed state. Every other
  effect still needs fresh UID/resourceVersion authority. Unrelated content,
  replacement and finalizer drift remain fenced. Disposable Celld teardown
  passed; retained migration and exact downstream adoption remain open.

- Kubernetes infrastructure receipts now bind a provider-keyed digest of the
  live object's protected content. Renewal tolerates a new resource version
  after status-only writes while retaining spec, identity, metadata and target
  write fencing. First PVC binding requires an exact live PV claim reference
  and pins PV identity. The disposable Celld path still fences a joint
  Deployment/PVC transition; physical completion remains an open gate.

- The selected TypeKro adapter now stamps infrastructure ownership evidence
  into both the declaration and its digested direct execution record, so the
  live Kubernetes manifest matches provider discovery. Receipt renewal carries
  signed admission across unchanged partial multi-resource installations.
  Disposable Celld apply advanced through operator bootstrap; a later
  ObjectStorage observation drift still leaves physical qualification open.

- Kubernetes infrastructure safety can renew an expired, signed observation
  after live drift comparison without carrying mutation authority forward. An
  isolated Alchemy operation-host candidate now uses TypeKro's effect-time gate,
  a single lease and a receipt lock for each direct Kubernetes mutation. Exact
  package adoption and physical apply/delete/recovery qualification remain open.

- The CelldFleet CRD advances to `v1alpha1-4`: public and Secret-backed
  runtime environment names have a 256-character limit so Kubernetes admits
  the authored CEL exclusivity rule. The live installation still requires a
  TypeKro version that preserves canonical CRD enum and CEL fields, and
  per-effect infrastructure admission remains an open physical gate.

- Celld runtime and operator image contracts now accept immutable references
  from a selected registry with an explicit host port, including Harbor. The
  shared runtime/OpenAPI pattern advances the CelldFleet CRD schema revision
  to `v1alpha1-3`; existing CRDs still require fenced migration. Publication
  by digest and private node pull remain physical qualification gates.

- CelldFleet CRD readiness now checks resource scope, names and the status
  subresource alongside the exact served schema and established conditions.
  The portable readiness evaluator revision advances to `2`. This guards both
  owned bootstrap and future external-operator admission; retained operator
  migration and controller compatibility remain separate gates.

- Alchemy deployment planning now accepts an explicitly injected external
  `HarborInstallation` as a passive dependency of its managed Harbor project.
  It verifies that the project carries the same selected installation, endpoint
  and administrator Secret references, and rejects other unmaterialized
  external readiness edges. The project provider still checks Harbor through
  its API on apply; physical publish and private node pull remain open.

- The selected Harbor graph now orders an injected installation through its
  project without also adding a redundant installation-to-application edge.
  This lets Alchemy validate the same external installation reference emitted
  by the compiler. A public-binding regression covers two shared projects.
  A disposable selected external-installation graph published by digest and
  proved private node pull. The qualification probe deletes a retained test
  Namespace only when its live UID matches this graph's persisted TypeKro
  creation; owned-installation and retained-state qualification
  remain open.

- Celld operator bootstrap now requires the exact served CelldFleet OpenAPI
  schema and established CRD conditions through one portable TypeKro
  readiness strategy. The live upgrade gate uses the same source check.
  This does not adopt the incompatible retained `v1alpha1-1` CRD or qualify
  an injected external operator; retained migration and physical fleet
  recovery remain open.

- Selected provider-private `config.env(...)` references can now carry an
  exact Kubernetes ConfigMap key identity. Generated HTTP and workflow
  workloads project only that declared key; required references without a
  projection and cross-namespace references fail before deployment effects.
  The framework does not create the source ConfigMap. Its retained lifecycle,
  exact packed consumer and physical selected startup remain qualification
  gates.

- Local planning now reports an error for a selected private provider runtime
  whose credential, configuration and PostgreSQL projection has no local
  lowering. This prevents the legacy supervisor from starting an apparently
  ready application whose private operation would fail at invocation. The
  accepted API-owned Alchemy handoff and exact packed consumer journey remain
  open.

- Blocked API admission for selected local PostgreSQL now verifies that its
  Alchemy physical resource inventory contains exactly one retained Volume and
  one Container per distinct implementation, with aliases sharing the pair.
  Missing or unexplained IDs fail before state CAS. Generic local resource
  ownership, effect activation and retained migration remain open.

- Selected assembly profiles with native model commands now require a concrete
  EventLog binding, unless the application provided one unconditionally.
  Profile graph selection rejects the historical implicit NATS command
  transport before deployment planning. The neutral regression covers missing,
  selected and unconditional bindings; exact packed consumer and physical
  broker qualification remain open.
  The generated-model fixture now declares that binding explicitly while
  exercising qualified database injection through its existing disposable
  migration/command test. It also selects an external PostgreSQL binding and
  carries an authored model view into a generated gateway. An opt-in physical
  test starts disposable PostgreSQL 16 and JetStream, applies the emitted
  migration, then runs the generated command processor and public gateway.
  Command replay leaves one Parent/Child write; a constraint-failed command
  retains the documented durable failure with no partial rows. The authored
  view reads the successful row through the generated query, and both rows
  retain exact values after database restart. Selected provider lifecycle,
  exact downstream consumption, product
  rights readback and the two-service journey remain open.

- Provider-private callback serialization now resolves a named module function
  supplied as an object property and includes its module dependencies. The
  authored declaration must still match the actual runtime function; unresolved
  or mutable captures remain rejected. The neutral source regression passes;
  exact packed consumer and generated workload qualification remain open.

- Provider-private constructors can now receive typed non-secret literal
  `parameters` in addition to selected config, Secret, PostgreSQL and provider
  dependencies. The literal policy must match the enclosing concrete
  implementation configuration, and only the selected branch is emitted into
  generated HTTP/workflow runtime. Source tests cover mismatch, mutation,
  executable-field rejection and selected-branch lowering. Exact packed
  consumer and physical workload qualification remain open.

- Agentic Start update checks now include the generator's managed
  `package.json` override in their digest projection. A clean packed project
  reports that file unchanged, while editing the pinned override is detected;
  update application also merges the managed override while retaining
  application-owned entries.

- The deployment Alchemy package now declares its existing Core runtime
  import as a direct package dependency, so packed consumers receive the
  local PostgreSQL contributor's canonical configuration helpers.

- Provider-private constructors authored with an unqualified capability token
  can now back separate named assembly bindings through one concrete
  implementation. Exact source-token identity prevents a same-name token from
  borrowing the constructor; a qualified constructor remains confined to its
  qualifier. Source tests cover selection and rejection. Exact packed consumer
  consumption and physical workload execution remain open.

- The Node composition runtime entrypoint now bundles external packages that
  author Applik8s capabilities into the same framework instance as the
  assembly planner. Their validated implementation metadata stays in one
  private registry during Alchemy planning; unrelated native packages remain
  external. A neutral package-boundary regression loads an external provider
  constructor and resolves its exact selected implementation. Exact packed
  downstream consumption and physical Starter execution remain qualification gates.

- The opt-in OrbStack managed Harbor probe now derives a concrete profile
  binding, creates a disposable private project and scoped push/pull robots
  through the source-owned provider, publishes through the selected artifact
  provider, and requires an immutable-digest node pull. It resolves the
  administrator and robot Secrets through the maintained deployment resolver;
  operators do not configure a test project or robots by hand. A physical run
  reached Harbor with a valid robot but exposed the retained installation's
  missing Rook RGW object store, which makes blob upload return HTTP 500.
  The probe now stops before project creation when that storage is unready.
  Harbor publish/pull and AWS-hosted Kubernetes qualification remain open.

- Native Drizzle `pgPolicy(...)` declarations on required-context models now
  travel into the generated PostgreSQL migration contract. The migration
  compares each declared policy with a temporary PostgreSQL-normalized policy
  on the same table, removes the temporary policy, and rejects missing,
  altered, or undeclared policies before recording framework completion. A
  disposable PostgreSQL 15.6 check admitted scoped plus shared-read/lock
  policies and rejected a broadened `USING true` policy. Exact packed consumer
  migration and cross-service qualification remain open.

- Read-only `journey()` handlers can declare `application-queries` and use a
  generated `ApplicationQueryClient` without a command client. Command journeys
  retain their command plus query admission requirement; missing public methods
  block before setup. Exact packed product consumption and live E1 admission
  remain separate qualification gates.

- `ContainerRegistry.local()` now authors the local image-store binding with
  typed, inspectable provider provenance. The existing `.orbstack()` form and
  deployment discriminator remain compatible. Deployment still verifies that
  every selected Kubernetes node shares OrbStack's image store before effects;
  other clusters use a concrete OCI or Harbor binding. A retained profile
  changing constructor names needs the deployment-state migration review.
  Harbor's physical publish, credential and node-pull qualification remains open.

- Selected private providers now declare typed provider dependencies once in
  `defineApplicationProviderRuntime(...)`. The canonical plan retains bound
  and inline constructors, while generated HTTP and workflow workloads build
  dependencies before consumers and project only declared callable methods.
  Lowering rejects operation edges that lack the matching constructor
  declaration. Packed downstream execution and physical provider authority
  remain open qualification gates.

- The CelldFleet CRD now renders its runtime environment exclusivity rule as
  Kubernetes `x-kubernetes-validations` admission, alongside the existing
  object-store credential rule. Its structural revision advances to
  `v1alpha1-2`; retained clusters require exact schema and lifecycle migration
  review before adopting the new operator bootstrap. The opt-in Kubernetes
  upgrade test now requires the server-observed CRD schema to equal the
  generated schema, rather than accepting the revision label alone.

- Blocked cluster-infrastructure discovery now reports the desired provider
  identity/digests and bounded incumbent object identities with observed
  ownership and migration metadata. Planning still refuses effects until
  exact adoption or authorized retained-state migration is established.

- Deployment registry resolution now rejects an OrbStack local image-store
  binding when any selected Kubernetes node lacks OrbStack's Docker image
  store identity. A Kind or mixed-node context must select a reachable OCI or
  Harbor binding before image publication. This is a read-only preflight;
  physical image pull and retained registry migration still require evidence.

- Alchemy now refuses to plan a managed Harbor project when its selected owned
  installation edge has no materialized TypeKro handle. The project keeps the
  installation as an ordering dependency; injected external installations
  remain external lifecycle bindings.

- Native PostgreSQL migrations now preserve an existing exact scoped RLS
  policy installed by committed application SQL. The framework creates a
  policy only when none exists and fails closed on undeclared or incompatible
  policies, preventing two permissive policies on one scoped table.

- Profile `provide(...)` now type-checks the object implementation arm of a
  token that also accepts a legacy primitive selector. Existing IndexStore
  profiles compile without weakening token-inferred provider checks.

- Operator bootstrap, revoke and break-glass now canonicalize HTTP(S) issuer
  URLs before deriving the exact identity and grant key. This matches the
  provider-admitted Ory identity when an operator supplies a trailing slash.
  Opaque issuers remain exact; ambiguous URL credentials, queries and
  fragments fail before any authority write.

- Selected assembly private providers now project one literal profile value
  and only their exact Secret/PostgreSQL mount names into managed workloads.
  A generated HTTP identity profile consumes that same selection, avoiding
  duplicate conflicting environment declarations. Packed downstream runtime
  qualification remains open.

- Compiler discovery and compilation now keep the concrete assembly-profile
  grant when an instance spec materializes deployment values. Selected private
  provider authority survives that projection even with no legacy branches.
  Packed downstream planning and managed runtime execution remain open.

- Concrete assembly profiles can wrap a validated provider-private
  constructor as an inspectable capability implementation. Both the
  application and portable declaration boundaries check the exact qualified
  token, and ordinary values still pass the provider guard. Exact packed
  consumer planning and managed execution remain to be qualified.

- Provider-private constructors now accept a qualified
  `TransactionalDatabase.named(...)` token for a selected PostgreSQL
  dependency, while retaining injected-binding compatibility. This keeps
  private SQL authority typed through assembly profile selection without an
  unconditional database binding. Exact downstream profile/constructor and
  managed workload qualification remain open.

- Agentic Start Starter historical usage now binds the supported Kubernetes
  object-storage lakehouse dataset and queries to its provisioned S3-compatible
  ObjectStorage provider. The explicit `local` profile retains DuckDB. This
  preserves one typed historical surface while placing snapshots in a shared
  physical authority; exact packed publication/query and retained-data
  migration qualification remain open.

- Runtime-only public gateway ApplicationHost placement no longer labels
  declarative command contracts as executable credential consumers. It keeps
  the command handlers in the physical artifact ownership set. This unblocks
  selected-profile runtime-access validation without granting a Secret to an
  invented execution boundary; exact packed plan and gateway execution remain
  downstream qualification gates.

- Agentic Start Starter now selects its concrete Kubernetes workflow gateway
  for its OrbStack/Kubernetes deployment. The explicit `local` profile keeps
  the local gateway. This closes the selected-plan target mismatch without an
  independent target selector or a product-side provider override. Exact packed
  product planning and live gateway readiness remain to be qualified.

- Kubernetes and AWS `applik8s plan` compilation, and Kubernetes `deploy`
  compilation, now explicitly retain the TypeKro composition consumed by
  subsequent plan/deploy phases even under `.applik8s/`. Standalone `build`
  qualification keeps its ephemeral default. Exact packed consumer planning
  and provider readiness remain separate gates.

- Generated query, search and PostgreSQL bindings now carry trusted context as
  a schema-only portable contract. They validate admitted values against the
  authored frozen JSON Schema without pretending a generated validator is the
  original ArkType declaration. Live authoring handles remain factory-issued.

- Generated workloads now verify preapplied authority and observation schema
  without rerunning table/index DDL as the restricted runtime role. The
  compiled framework migration owns observation schema creation and cleanup.
  Retained table ownership and migration-role adoption need separate physical
  qualification before deployment acceptance.

- Mixed global/scoped PostgreSQL bindings now admit missing trusted context
  when their declared default is `global`: no scope is installed and reads
  follow only global invalidations. Required defaults still reject before SQL;
  scoped models rely on forced RLS and a non-bypass runtime role. Exact packed
  product and physical RLS qualification remain open.

- Anonymous query compilation now resolves the unqualified IdentityProvider
  binding across qualified profile implementations. Agentic Starter, Dedicated
  and External Ory providers supply optional session admission: absent sessions
  may read explicitly anonymous snapshots, while presented invalid credentials
  fail closed. Exact packed consumer and restart qualification remain open.

- Generated query gateway artifacts now give a semantic query distinct physical
  runtime-access identities when it executes in multiple workloads. Each
  workload receives only its own artifact Secret projection; the public host
  façade remains separate. Cross-workload artifact reuse fails closed. This
  source change requires exact downstream plan and runtime qualification.

- The selected Kubernetes deployment compiler now honors an implementation's
  optional deployment contributor. An exact profile-bound provider with no
  declared contributor remains runtime-only and owns no infrastructure;
  declared but unavailable contributors still fail. Provider readiness and
  runtime qualification remain separate gates.

- Deployment planning now recognizes both concrete WorkflowGateway providers
  and rejects a gateway selected for the wrong execution target before it can
  become a physical plan. The local gateway requires local-supervisor authority;
  the Kubernetes gateway requires a Kubernetes target.

- Qualified `application.inject` now keeps only profiles that actually bind
  the capability. Selecting another profile fails with
  `CONNECTION_PROVIDER_BINDING_MISSING` before deployment, so an authoring
  fallback cannot reuse a retained provider from a different profile.

- Target-free assembly-profile provisions now resolve through the public
  qualified `application.inject` handle and `application.database.bind` into
  a native Drizzle model without an unconditional duplicate provider. Selected
  managed PostgreSQL contributes one CNPG Cluster through TypeKro; external
  selection contributes none. Managed private workers obtain the selected
  constructor branch from trusted discovery authority. Local provider effects,
  retained migration and the original E0 customer journey remain open.

- `application.profile(...).provide(token, implementation)` now checks the
  implementation against the token's TypeScript contract. A mismatched
  provider fails at authoring typecheck; the runtime metadata guard remains.

- `@applik8s/testing` now exposes the versioned
  `JourneyIdentityPublicHttpTransport.v1` journey capability. It creates only
  opaque fixture-bound public HTTP clients and supports separate fixture
  revocation; absent transport blocks before setup in local, deployed, and
  browser modes. This source candidate does not supply a host token, private
  client, test bypass, or original-application qualification.
  Fixture identity is sealed and context-issued: equal same-run claims, copied
  records, cross-run records, and claim mutation cannot reach `runAs`, public
  HTTP binding, or revocation; a reissued fixture remains separately revocable.

- The internal native PostgreSQL selected execution join can lower complete
  authored concrete image/physical/config declarations into one compiler-issued
  sibling cohort and private artifact path set. The fenced Alchemy callsite
  binds selected Secret-source references to exclusive files and owns its
  fixed restricted SQL check; caller-supplied effect/readiness callbacks are
  rejected. Missing/foreign sources fail before lease or Docker. Public local
  startup, runtime Secret projection, physical qualification and retained
  migration remain open.

- Internal native PostgreSQL selected-cohort observation now checks a real
  restricted runtime SQL login and exact retained Docker identities before
  exposing only non-secret typed endpoint metadata. It is not connected to
  public provider startup or application RLS policy qualification; E0 remains
  blocked pending authority and original journeys.

- The internal native PostgreSQL Alchemy effect path now persists one sibling
  volume-claim nonce before effects and verifies per-volume claim labels after
  Docker's idempotent create. A competing writer's volume cannot be mistaken
  for a new owned volume between read-only observation and container attach;
  the fresh path forbids retained-volume removal. This is source-only, with
  public provider startup and retained reconciliation still blocked.

- Native `Database.postgres.local` concrete bindings can now declare exact
  Docker names and a host port in an application-selected profile. The internal
  selected-cohort compiler handoff requires a pinned image declaration and
  rejects undeclared or conflicting physical
  input before any effect. No public provider startup, Secret issuance or E0
  physical acceptance is claimed.

- Internal native Alchemy execution now requires a graph/profile-selected,
  binding-complete in-process handoff as well as compiler-issued requirements.
  It rejects zero, missing, foreign and unselected native bindings before
  lease/state/Docker while preserving two aliases to one physical provider.
  The public local command is still fail-closed pending physical E0 gates.

- Internal native Alchemy admission now distinguishes compiler issuance from
  a self-consistent caller digest. It verifies the selected plan and exact
  native apply/readiness requirement semantics before any state or Docker
  read; forged phases, empty node coverage, IDs, prerequisites and contributor
  contracts fail closed. No public native provider activation is implied.

- Internal native PostgreSQL Alchemy execution now shares one persisted sibling
  lease with its provider effects: every Docker service call below the Volume
  and Container providers is fenced before and after, including replacement,
  deletion and bridge operations. Exact selected contribution/requirements
  and private artifact paths are checked before work; private creation is
  guarded under that same epoch. This is source-only and not a public native
  launch, retained migration or E0 readiness claim.

- Native PostgreSQL selection now requires the full selected binding set,
  including aliases to a shared implementation, and internal cohort
  preparation rejects incomplete or foreign physical bindings before effect
  dispatch. The real Alchemy post-apply Docker bridge repair now requires a
  current lease fence. Underlying Alchemy Docker commands and public provider
  orchestration remain unfenced/unqualified, so `applik8s dev` continues to
  fail closed rather than launch this provider.

- Added an internal, lease-serialized native PostgreSQL sibling execution
  boundary with durable unknown-outcome fencing and exact retained Docker
  re-observation. Public CLI activation, Alchemy effect callbacks, restricted
  SQL/runtime projection and versioned retained migration remain open; this is
  not public E0 qualification.

- Corrected native PostgreSQL retained Docker admission to require the exact
  expected private mount set and sole loopback 5432 binding in configured and
  observed ports. A foreign public port or bind can no longer accompany an
  otherwise matching retained ID; the just-returned Alchemy bridge guard also
  rejects this drift. The selected-identity CLI regression now type-narrows
  JSON configuration. These are fail-closed source corrections, not a fenced
  public native apply or retained migration.

- Native local PostgreSQL's public development path now checks each selected
  graph binding against the exact compiler implementation-plan artifact before
  local planning. A read-only Docker authority observer canonicalizes explicit
  context aliases by daemon ID and fails closed on duplicate sibling claims,
  foreign fresh names/volumes/ports or mismatched retained identity. This is
  not native CLI apply, SQL readiness, fenced adoption or migration; the local
  supervisor still rejects its unbound native provider before startup.

- Native Docker PostgreSQL's operational apply now checks the exact returned
  container, retained volume, default bridge and loopback port. If an Alchemy
  restart leaves only that owned default bridge detached, the method restores
  and rechecks its attachment; foreign identity/network/port still fails
  closed. Source-owned selected-provider physical probes passed under two
  isolated Docker context aliases, but public CLI coordination, daemon-alias
  identity, runtime projection and retained-state migration remain open for
  independent review and exact packed-consumer qualification.

- Generated AI agent bundles no longer add 120-column wrapping whitespace;
  minification, function names, self-contained telemetry, external maps and
  admission guards remain intact. The positive worker measured 2,209,602
  bytes against the unchanged strict `<2,210,000` limit. Selected-profile
  connection mapping now tolerates unrelated authored optional `undefined`
  metadata through a connection-only graph projection while retaining strict
  canonical plan identity and fail-closed connection checks. Agentic Starter/Developer
  actual-pipeline regressions and neutral provider-reference tests cover that
  correction. The existing modular HTTP fixture now declares its local
  transactional database binding; authored `aliasOf: null` is recognized as
  no alias, not as authority, and unbound profiles still reject. Independent
  source/byte review, maintained receive and consumer
  replay remain open.

- Generated typed HTTP, workflow, and agent query execution now share one
  gateway selector: an inferred internal HTTP callback receiver takes
  precedence over simultaneous public browser publication, while duplicate
  receivers or public-only ambiguity still reject. Local supervisor planning
  also honors concrete assembly-selected providers even when a qualified
  semantic provider retains inactive legacy profile branches; a mismatched
  selected profile rejects. Neutral regressions and exact consumer replays
  remain part of the review/qualification gate.

- A selected concrete profile now validates all authored database runtime
  consumers before generated discovery/build output, even without local
  processor or migration artifacts. Missing qualified bindings fail closed;
  explicit named bindings and unrelated valid providers retain their own
  authority. Portable trusted-context runtime validation is separated from
  ArkType authoring to avoid bundling unused parser code in a generated agent,
  retaining parser and canonical-identity checks for live declarations. The
  positive worker shrank by 174,462 bytes, but remains 21,387 above its
  unchanged budget. This candidate requires independent review, exact pack,
  maintained receive and downstream journey qualification.

- Typed HTTP receipt authority now fails closed for two stores without a
  semantic selector even when a route's model effect uses only one store.
  Route effects remain projected as separate consumers; they cannot promote
  their own connection into the authorization-receipt authority. A bounded
  adversarial two-provider regression covers either route model, explicit and
  canonical selection, generated URL and dependencies. Independent review,
  maintained receive, exact packaging and customer replay remain open.

- Model-free typed HTTP workers now select their authorization receipt database
  from the identity provider's concrete binding or a unique canonical
  `application` runtime authority, including with a second physical PostgreSQL
  provider. The selected environment and provider dependency agree; ambiguous
  or missing authority remains a compile error. Neutral source regression is
  owner-local pending independent review, exact pack and product replay.

- The compiler output-run settlement correction now also joins reactive
  workload groups, generated Job/managed-model/processor callback writes,
  schedule-control modules and ApplicationHost web-asset copies before an
  error permits ephemeral cleanup. A controlled held-copy host regression
  reproduced the old early rejection and verifies the correction. This is
  owner-local source pending independent review, maintained receive, exact
  pack and customer replay; it changes no provider/target authority.

- Function-native HTTP, MCP and AI agent multi-workload emission now settles
  every started sibling before returning a synchronous contract error or
  asynchronous bundle/write error. An ephemeral compiler run can then clean
  its own directory without racing an emitter. A controlled held-bundle HTTP
  regression and sibling MCP/agent artifact regressions cover later-workload
  validation failures; retained output and the marker ownership boundary are
  unchanged. Independent review, maintained receive, exact pack and downstream
  journey replay remain open.

- The authoritative public `model()` now types and captures an immutable
  `applik8s.scopedScalarIdentity/v1alpha1` identity policy with a declared
  opaque field. `app.database.postgres(..., { schema })` automatically lowers
  it into native generated routing and RLS migration; profile-safe concrete
  `app.database.bind` uses the same public declaration for owner PGlite
  beforeCommit/participant two-scope execution. Scope values remain
  provider-admitted, not caller input. The reviewed lower native policy and
  ordinary scalar behavior are unchanged; separate source review/receive,
  exact pack, restricted retained physical PostgreSQL and E1 journey remain
  open.

- Opt-in native `applik8s.scopedScalarIdentity/v1alpha1` derives a versioned
  PostgreSQL scalar primary key from provider-registered trusted scope and a
  separately stored opaque ID. Generated create/update/delete and the command
  kernel keep the key, RLS scope and opaque ID immutable; direct participant
  insert/edit fail closed on opted models. Owner-local compiler/PGlite coverage
  includes same-opaque two-scope native migration, beforeCommit participant,
  scoped readback, replay/conflict and foreign-target rejection. The C1374
  narrow e080 source acceptance still needs separate union review/guarded
  receive above the already maintained c6ce source-map correction. Exact
  package consumption, restricted physical PostgreSQL retained migration and
  downstream acceptance remain open; the independent source-map policy below
  remains intact.

- The selected concrete local EventLog provider now contributes a typed,
  value-less client `managedPort` endpoint alongside its retained canonical
  NATS container, data volume, stream and any declared durable consumers.
  Exact resource/binding identities remain unchanged; the native supervisor resolves the declared
  provider port to a lease-owned loopback NATS address instead of trusting an
  ambient URI or legacy `applik8s-local://` compiler placeholder. The shared
  plan contract rejects an incorrect managed owner, port, name or literal
  endpoint before startup. This is native selected-local source convergence,
  not a new `--target`/installation selector or a rewrite/adoption of existing
  deployment state. READ-only legacy decoding and versioned retained physical,
  endpoint, data and lifecycle authority migration remain distinct. No real
  owned PG/NATS broker, application processor, generated readback or scoped
  teardown was exercised; independent source review, exact pack/product
  consumption and the original physical journey are still prerequisites.

- Compiler-emitted local processor plans now link the process's exclusive
  reload group to the declared managed JetStream provider/durable consumer.
  A native supervisor can privately bind a joined committed PostgreSQL
  command/outbox event to a stored named broker message and ack, stop/start
  that exact process, and demand a distinct second committed event with
  advanced stream and **consumer** delivery plus both durable ack floors.
  Mint-time plan/reconcile epoch, run/lease and owned PG/NATS provider runtime
  generations reject same-session stale proofs before broker access or
  process restart, even after an old plan digest reappears. A changed stream
  position without advanced consumer delivery/ack cannot count as continuity.
  The returned `owned-process-restart-and-transport-only` observation keeps
  replay and duplicates `unverified`; original owned-provider PG/NATS proof,
  ordinary generated query readback, scoped post-teardown physical absence,
  numeric journey event revision, independent final review, source receive,
  exact package cohort and original downstream consumer remain open. This is
  not a full phased `JourneyExecutionAdapter` or passing `JourneyResult`.

- Owned local PostgreSQL event-outbox source now checks an exact command inbox
  and durable result, event envelope, payload digest and publication row. A
  live native supervisor can correlate that committed proof to a named local
  JetStream message and durable ack, deriving its event subject through the
  owning NATS publisher from the stored contract/partition before broker
  observation. Caller-supplied subjects and transport IDs alone cannot mint
  this `outbox-to-transport-only` observation. It is not a processor restart,
  no-replay, numeric journey revision, or scoped physical teardown receipt;
  no original owned-provider journey has been qualified by this source slice.

- Agentic Start's optional `localProviders.host` now accepts the concrete
  managed-host provider returned by `ApplicationHost.managed(...)`, rather
  than requiring the host binding resolved later by profile assembly. The
  cast-free typed local fixture retains PostgreSQL, JetStream, identity and
  host constructor identities and keeps Starter unchanged. This public type
  correction adds no target/placement selector or physical provider proof;
  exact packed product compatibility and retained journeys remain open.

- Workflow credential admission now records assembly versus installation
  authority. A target-free assembly selection validates the concrete
  WorkflowEngine token key and worker Secret reference against a trusted
  authored profile branch, while an installation selection keeps exact
  discriminator matching; forged credentials fail closed. This is a generic
  compiler boundary correction, not a new provider or target selector and not
  physical workflow/PostgreSQL/JetStream lifecycle evidence. Final independent
  review, maintained replay, exact artifact/product consumption and the
  separate transport/application journey qualification remain required.

- Profile-selected v0.9 application builds now omit the optional handler
  source map only for the explicit `local` assembly profile. Builds without a
  profile, other profiles, and ordinary operator builds retain normal emitted
  maps. The compiler still requires a physical map when normal emission is
  selected, and the unchanged 700 MiB retained-output budget applies before a
  publishable compile result. This changes build policy, not concrete provider
  binding authority, deployment state, or physical provider qualification.

Local supervisor sessions can read named managed JetStream stream/consumer
delivery, message subject/ID, durable ack floor and cursor while their owned
provider and lease remain live. The snapshot is transport-only and cannot
attest command/outbox causation, processor restart or physical teardown. A
literal owner-supplied NATS endpoint cannot substitute the managed binding.

Public CLI local supervisor sessions now mint a short-lived typed PostgreSQL
read/test grant only for the live native provider they own. The grant carries
the exact loopback endpoint, restricted `applik8s_runtime` role, credential
binding, plan/lease/provider generation and expiry, with `assertCurrent()`
invalidated by stop/reset/reconcile or runtime replacement. It does not expose
an ambient `DATABASE_URL` or administrative role and does not itself qualify a
physical provider or downstream fixture.

- Compiler artifact inventories now carry the selected retained or ephemeral
  output lifecycle. The unchanged 700 MiB retained-publication budget still
  fails closed for retained builds, while exclusively owned ephemeral
  qualification runs are inventoried without being misclassified against that
  retained threshold and remain cleanup-guarded across success and failure.
  Existing inventories and run identities cannot be relabeled to another
  lifecycle; no transient or peak budget is claimed.

- `@applik8s/testing` now provides `applicationClientJourneyAdapter(...)`, a maintained domain-neutral
  binding for adapters whose public-admission lifecycle uses generated `ApplicationCommandClient` and
  `ApplicationQueryClient` instances. Submit, reconciliation/rehydration, and durable readback cross
  those client contracts in local, deployed, or browser-capable modes when the selected transport is
  advertised by the wrapped adapter; unsupported capability blocks before handler entry.

- Compiler output roots now emit a portable digest-backed
  `artifact-inventory.json`, report logical bytes, host-reported filesystem
  allocation when available, and duplicate-content opportunity, reject
  symlink and special-file output contexts, preserve dispatcher inputs until
  consumer evidence exists, and enforce a measured logical retained-byte
  budget before returning a publishable compile result. Peak usage remains
  unclaimed until it is observed at the lifecycle boundary.

- Application callback serialization now follows the source file for ordinary
  module-scope callback arguments as well as object-property callbacks. Exact
  helpers, constants, and imports remain available to generated runtimes, while
  unresolved or mutable local captures still fail compilation. Directly exported
  queries returned by an included module's two-argument `Model.view(options,
  handler)` declaration now enter the browser public gateway without leaving
  their compiler-inferred receiver or broadening their authored authorization;
  unexported sibling queries remain private.

- Native `Model.<mutation>.beforeCommit(...)` policies now resolve their complete
  immutable module closure before artifact emission. Captured relational views
  are recorded on the command handler, hydrated in the generated processor, and
  read through the owning PostgreSQL transaction; module constants, helpers,
  imports, model/event/command handles, and authority helpers remain available
  without replaying application setup. An unresolved capture fails compilation
  instead of producing a callback that throws on first invocation.

- `@applik8s/testing` now provides a Profile-bound disposable authenticated
  PostgreSQL execution runtime. It validates exact emitted psql
  migration artifacts through a bounded control-directive contract, installs
  transaction-scoped principal/workspace context, routes public command, query
  and immediate-runtime operations, and durably binds command results to
  deep-frozen immutable receipts. Handlers use an expiring structured public-table
  capability whose API cannot issue raw SQL, change roles or select the runtime's
  private schema. Qualification journeys can drop an acknowledgement after
  commit, recover without resubmission, reopen the same durable engine store,
  verify runtime-owned control and retained-migration occurrences, emit provider
  and physical receipts, and prove residue-free teardown. The embedded provider
  rejects unsupported PostgreSQL extensions before allocation and reports engine
  sessions rather than OS processes, so extension- or process-dependent journeys
  remain unsupported.

- Publishable packages now carry a deterministic hash-only receipt for their
  source tree, package manifest, complete inherited compiler-config chain and
  emitted `dist` tree. Every
  package runs the same prepack verification, so `npm pack` and `npm publish`
  reject missing or stale ignored build output before an archive can be
  accepted. Fresh installed packages preserve maintained callback dependency
  declarations in compiled JavaScript without shipping embedded TypeScript
  source or weakening callback closure validation.

- Exact Billing change and cancellation accept a stable logical `intentId` and
  `expectedRevision`. Reservation atomically binds both values with the frozen
  target, generation, operation, canonical payload digest and payload. Identical
  redelivery and lost acknowledgements recover one effect; conflicting key reuse
  or a stale new revision fails before provider work, and a later intent may repeat
  an earlier payload as a distinct effect. Retained pending, unknown and applied
  receipts keep their pre-correction identity under the `c742-v3` migration;
  unresolved retained work uses the authorized zero-replay path.

- Exact Billing change, cancellation and webhook replacement now share one
  production PostgreSQL transaction boundary for subscription target/generation,
  owner/epoch claim and durable effect receipt. Independent workers use the
  exported coordinator and PostgreSQL store; unstructured provider throws become
  unknown after possible entry, and only structured pre-entry evidence permits a
  new submission. Current gateway authority can persist an audited no-replay
  resolution without erasing the unknown effect. Retained migration defers live
  claims through a guarded update and resumes its keyset cursor only after the
  claim is resolved; the `c700-v2` admission barrier stays closed until complete.

- Source-owned journeys can now declare application fixture requirements for
  exact pre-handler admission, select real native options by accessible target
  and value or visible text, and reconcile a lost command acknowledgement
  through the retained public command handle. Handlers resolve the immutable
  admitted fixture by declared ID and owner, while browser adapters can carry a
  JSON-safe command identity across the DOM boundary and rehydrate the original
  client handle without a second submit. Fixture evidence is validated before
  handler entry; browser actions require declared support, fresh exact-target
  identity, and nominal client-owned handle provenance. Stale handle disposal
  cannot erase a newer retained identity, and handles are frozen before publication
  so adapters cannot replace their snapshot or refresh behavior. Rejected fixtures and unavailable
  select/action adapters return precise blocked results without entering the
  handler; command reconciliation preserves the command ID and idempotency key
  and never republishes the mutation. The native command gateway stores the optional
  reconciliation key additively and revalidates result-read authority before
  returning the original durable result.

- Hosted public-surface materialization now recognizes function-native route
  query bindings as callback-owned. Re-exporting the bound model or query keeps
  its compiler-inferred generated receiver, namespace and top-level cursor
  Secret instead of relocating the query to an unrelated runtime-only gateway.

- Hosted public-surface materialization now preserves an authored query-only
  gateway's command isolation. Model exports no longer migrate the full
  application command catalog onto that stable public identity; directly
  exported commands and authored command bindings retain their explicit
  authorization contract.

- C585 hardens the fresh-consumer Vite bootstrap: callback-owned HTTP queries
  remain private on their inferred generated-deployment receiver, generated
  paths cannot overwrite consumer files, failed writes preserve prior state,
  and Nitro's first build re-discovers source after its early prerequisite.

- Fresh Vite consumers now generate their authoritative browser facade and
  gateway modules during the first clean build. Hosted runtime gateways absorb
  only otherwise-unassigned entrypoint exports, while callback-owned internal
  queries stay private. Rebuilds rediscover source, invalidate stale facade and
  web-artifact state, preserve consumer-owned generated files, and publish
  compiler-owned files atomically. See
  [Vite facade bootstrap](docs/vite-facade-bootstrap.md).

- The maintained Agentic Starter profile now binds its qualified historical
  dataset and query capabilities to DuckDB. Generated application hosts start
  a concrete profile-selected lakehouse runtime without consulting the legacy
  deployment-target selector; Kubernetes profiles continue to require an
  individually qualified external lakehouse provider.

- Agentic Developer, Dedicated and External inference profiles now preserve the
  documented `apiKey` credential-key default through Application installation
  materialization. An omitted optional key resolves to a concrete Secret data
  key instead of reaching selected-agent validation as an unresolved value.

- Installation lowering now preserves each current application-owned canonical
  provider Profile while materializing only its privately selected execution
  branch for credential comparison. Starter, Developer, Dedicated and External
  WorkflowEngine configurations therefore keep exact provenance and still
  validate concrete token and Secret identity; stale, forged, cross-owner and
  serialized graphs remain closed across every credential consumer. Optional
  external WorkflowEngine token keys use the declared `token` default in both
  symbolic profile policy and concrete installation execution. Generated
  credential preflight and worker resources hydrate Hatchet endpoints, TLS,
  token key and Secret name from the authenticated `schema.spec.profile`
  projection instead of freezing the compiler's selected concrete branch.

- Profile-selected agent compilation now validates active provider
  configuration separately from retained canonical profile policy. Inactive
  branches may retain unresolved configuration and Secret descriptors for
  provenance, while unresolved active values and non-data accessors still fail
  closed. Private workflow routing now accepts exactly one concrete selected
  WorkflowGateway even when its logical capability is qualified, and rejects
  missing, ambiguous, wrong-interface, unsupported, or identity-mismatched
  bindings.

- WorkflowEngine Profile authority now originates at trusted application
  authoring and discovery boundaries and is held only in module-private weak
  registries. Graph properties, symbols, duck-typed resolvers, public names and
  serialized copies cannot create or transfer authority. All five credential
  consumers validate the current owner generation; direct JSON input fails
  closed and fresh processes must rerun application discovery. Real physical
  implementation-plan graphs retain qualified canonical profile provenance and
  carry one privately bound selected variant through every maintained compiler
  projection, so Starter, Developer, Dedicated and External worker emission
  validates against the exact branch selected by its plan.

- Native command HTTP admission now returns `401 authentication_failed` for
  canonical, foreign-bundle, and wrapped missing/invalid/expired credential
  rejections, and `403 forbidden` for authenticated no-grant decisions. The
  trusted typed adapter runs before command publication or model transaction
  setup; copied codes, status-only and unrelated internal failures remain
  `500 internal_error`.

- Query subscription lifecycle now reconciles failed or cancelled logical
  memberships before opening a replacement HTTP/SSE stream. Delayed admission
  checks observe cancellation before acquiring a lease, and successful limiter
  acquisitions release exactly once when the physical stream ends. Multiplex
  `retryAfterSeconds` is retained as structured client error metadata and the
  query store honors that bounded server hint for reconnect timing. See
  [query subscription lifecycle](docs/query-subscription-lifecycle.md).

- Function-native workflows lowered through one durable task now preserve an
  explicit replay-safe terminal root-recovery policy. Task retries remain a
  separate boundary and do not create root recovery authority.

- Generated HTTP workflow-origin routes now inherit the originating route's
  exact workflow handles. Status and explicit-recovery handlers therefore use
  the generated gateway-bound handle even when callback instrumentation sees
  the workflow only as a context-method argument; conflicting inherited
  handles fail compilation instead of falling through to an unbound authored
  import. Lookup and recovery resolve a generated application-workflow wrapper
  only through its exact registered `run` handle.

- Root workflow recovery is now an explicit workflow opt-in with at most two
  total attempts. Current authority, original intent, expected terminal run,
  stable recovery identity, Lease CAS and attempt-scoped provider admission
  prevent ordinary replay, stale contenders, lease expiry or empty provider
  lookup from starting extra work. Unknown provider-create outcomes remain
  unresolved for exact-attempt reconciliation.

- Generated HTTP workers now re-admit identity-provider principals through the
  canonical operation authority before authorization. Persisted role bootstrap
  convergence therefore applies on the first request and after restart, while
  provider-asserted canonical roles cannot widen authority. Expected identity
  rejections are returned as authentication failures before the handler.

- Application authority migration now recognizes one exact semantic successor
  inside the grant's owning role when a generated permission's presentation
  ordinal changes, so equivalent permissions in another role cannot make the
  retained lease ambiguous. Active
  framework-managed operator and break-glass leases retain their bounded
  authority, while a still-active one-shot operator bootstrap converges newly
  declared permissions for the same provider-admitted identity. The admission
  path also completes an equivalent lease left behind when the successor
  manifest committed before grant migration, including re-pinning an unchanged
  permission ID to the current catalog revision. A same-ID permission whose
  effective authority changed, plus revoked, expired, ambiguous, or broadened
  authority, remains closed.

- Scope-bearing application models supplied by Agents, Approvals, Artifacts, Billing, Conversations,
  Data Lifecycle, Documents, Evaluations, Integrations, and Usage now declare required trusted-context
  access. This prevents a mixed shared/application database from silently treating workspace
  instructions, lifecycle requests, content, billing records, provider accounting, and run state as
  global data. Native command initialization fills the protected access property from the admitted
  context before its first SQL insert; the lifecycle package retains its `pending` database default as
  a fail-closed fallback for writes outside that runtime.

Packed application profile discovery now resolves generated operator runtime imports
from the application and compiler package dependency roots. Canonical Starter plans no
longer depend on a framework source-workspace `node_modules` path.

- Canonical Agentic Start hosts now receive concrete profile sizing from one maintained default table, preserving host identities and compatibility defaults. Selected-graph regressions cover all four profiles. Exact downstream qualification and retained migration remain separate; see `docs/agentic-canonical-host-capacity.md`.

- Added authenticated server-handler original workflow result observation with exact original input/owner binding, current authority and typed successful output. Nonterminal/failed/unavailable observations return no result; public status lookup remains output-free. Packed provider and downstream qualification remain open.

The AI runtime now uses the compatible public TanStack OpenAI base adapters directly, preventing fresh consumers from resolving the wrapper's incompatible transitive base. The package gate installs a fresh packed consumer and exercises Chat Completions and Responses with a controlled transport. See [compatibility details](docs/ai-fresh-install-compatibility.md).

## v0.9.0 (in development)

Destination-scope admission is now an inferred stream-processor graph
capability derived from an Acorn syntax tree of the serialized callback and its
executable helper closure. The compiler independently parses every serialized
handler before considering an optional dependency bundle. Direct, dot/bracket
assignment aliases, multi-property/default/assignment-pattern destructuring and
local dependency calls therefore receive the same durable-workflow,
bounded-query and single-service-grant checks; generated contexts expose the
runtime method only when that capability is present.

Notification requests now use required trusted-scope RLS and scope-local
idempotency. The maintained module hides its promoted request model, exposes a
redacted scoped status callable, and recovers provider acceptance whose receipt
was not durably retained by replaying the exact stored intent under the same
provider idempotency key. Generic provider failures remain `unknown`; only a
typed terminal rejection becomes `failed`. Existing installations require an
explicit owner-supplied scope backfill and reviewed index/RLS migration; see
`docs/notification-delivery-recovery.md`.

Explicit empty module schemas now behave like callback-only modules during
inclusion, preserving module identity without creating an empty native model or
query-schema binding.

Compiler-private Profile grants now share a revocable generation with their
exact discovered source graph. Repeating an unchanged capture is idempotent;
recapturing changed selector, Profile, branch, configuration or Secret
provenance invalidates every retained physical and later projection before any
workflow, managed-model, reactive, schedule or runtime-registration consumer
can use it.

Local development structural reconciliation now has a versioned retain-only
transition for removing obsolete resources under the same application, profile,
project, and supervisor lease. Exact source/target plans, runtime identities, and
complete removed/preserved volume sets are validated before mutation. Detached
volume inventory survives reset, lost removal acknowledgements replay without
deletion authority, recovery lease generations remain fenced, and reset refuses
noncommitted or malformed transition state after serializing with admitted
reconciliation and before cleanup. A failed target does
not restart obsolete writers. See
`docs/local-retain-only-transitions.md`.

Selected-agent emission now rejects execution configuration accessors before reading AI fields. The graph-selection exports have an explicit internal/opaque inventory disposition; compiler-owned provenance remains distinct from hostile-object admission.

Selected-agent emission now validates canonical plan/configuration correspondence and emits concrete external OpenAI-compatible inference without runtime assembly selectors. Credential-free bindings ignore ambient API keys; supported named Kubernetes Secrets remain explicit and required. Unsupported credential hosts fail closed. See [scope and remaining qualification](docs/selected-agent-canonical-emission.md).

Selected-agent provenance now materializes the expected provider configuration through the concrete installation binding before comparing it with the execution graph. Provider identity, correspondence, endpoint/model and Secret projections remain fail-closed.

Profile-specific `applik8s build` invocations can now accept `--instance <path>`
so concrete installation-bound provider values reach the compiler's selected-agent
provenance validation.

An internal canonical construction boundary now projects exact, plan-bound private dependency operations into a captured constructor and guard. It preserves managed-handle authority checks and rejects foreign, stale or incomplete inputs before construction. Generated workload wiring and host admission remain open; see `docs/provider-private-construction-progress.md`.

Selected provider-private implementations may now expose a declared static
callable leaf to typed HTTP/native and workflow callbacks through
`privateProviderOperation(...)`. The public declaration remains inert; generated
server workloads invoke the member only on the selected Secret/configuration/
PostgreSQL-backed constructor instance, preserve its receiver, and fail closed
when the member or private projection is unavailable. Browser/fetch callbacks,
canonical plan admission, packed consumer qualification and original application
journeys remain open.

Compiler discovery now preserves authored module provenance for `construct` and
`validate` callbacks passed to the public `defineApplicationProviderRuntime(...)`
registrar. Selected HTTP/native and workflow constructor modules can close over
their static helpers and imports without accepting ambient clients or renamed
discovery-bundle identifiers; unresolved or unsafe captures still fail closed.

Managed SearXNG and the corresponding Agentic Start profiles accept an optional `engineNames` allowlist. The selected TypeKro installation preserves the existing Secret reference, Redis limiter and HTML/JSON formats. Omission preserves image defaults. See [Web search](docs/web-search.md).

Discriminated installation profiles can project homogeneous string, number and boolean lists into their Kubernetes schema, including branch-specific lists and supported length bounds. The original ArkType schema still validates each selected profile.

SearXNG symbolic endpoints are captured inertly during authoring and validated at invocation. This corrects an eager-validation regression in the transport-observation change without permitting endpoint replacement after construction.

SearXNG now returns explicit transport observations and bounded `ApplicationWebSearchFailure` errors. Failures after a transport attempt remain unknown; raw causes are withheld. Response receipts state that deduplication is unsupported and usage/cost are unknown. These facts do not grant replay authority or substitute for durable accounting.

Canonical provider declarations now snapshot dependency slots, selected references, operation lists and required guarantees. Mutating caller-owned dependency records after declaration cannot redirect later profile resolution or expand provider-private operations. Shared implementation and capability reference identity remains intact.

An internal deployment evidence inspector reads the original operation and latest validated receipt without creating state or probing a provider. It distinguishes missing admission/receipt from recorded outcomes and rechecks current authorization before disclosing them. Changed bindings and revoked disclosure fail closed.

An internal read-only operation recovery path now shares retained admission validation without creating or rewriting records. It preserves original identities and unknown outcomes, distinguishes missing readiness from prior apply, and rejects changed input bindings. It supplies identity lookup, not completion evidence or authority.

Operational effect invocation now retains selected input/result schema methods before input validation or authorization. Replacing a caller-owned result validator can no longer turn invalid provider output into a successful receipt. Invalid output remains unknown under the existing protocol.

Provider-backed native migrations now emit an exact versioned PostgreSQL/psql artifact bound to the selected implementation and configuration, without requiring Kubernetes connection projection. Ordered source/history semantics and existing Kubernetes distribution remain preserved. Native execution still requires provider-owned migration authority; full local pipeline qualification remains open. See `docs/provider-native-migration-artifact-proposal.md`.

The experimental deployment compiler API `applicationImplementationWorkloadConnections` validates explicit artifact database-consumer membership and process/container environment groups against selected providers. Generated HTTP, reactive, processor, workflow, agent, job and MCP artifacts retain database provenance; local decoding and portable artifact serialization preserve it. Explicit empty execution membership survives decoding and deployment artifact emission, while missing membership stays absent. This is connection correspondence, not runtime authorization or private credential projection. See `docs/provider-workload-connection-admission.md`.

PostgreSQL role observations can run through the existing effect protocol using exact physical-plan input and current readiness authority. Retained operation admission distinguishes readiness from apply/destroy. Results report restricted role identity and observation time; unsupported replay, historical observation and cancellation are not implied.

Operational effect invocation now retains its original provider, lease, expected receipt revision and authority callback across awaited authorization. Caller mutation cannot redirect dispatch/state or replace the authority recheck after admission. Regressions reproduce the former redirection and revocation bypass.

The PostgreSQL SQL adapter exposes `assertApplicationPostgresRestrictedRole` to verify the connected database/session role, disabled privileged flags, no role membership, and enabled row security without changing the connection. Provider diagnostics are withheld on failure. This check is not schema or tenant-policy readiness. See `docs/postgres-restricted-role-readiness.md`.

Internal CLI method preparation now compiles complete execution requirements once and preflights every apply/readiness factory against the exact provider constructor version. Missing readiness, duplicate registrations, foreign application methods and invalid or schema-mutated input reject before any deployment dispatch. No method is invoked by preparation.

Initial deployment admission now binds the complete execution-requirements artifact, so recovery cannot substitute different required apply/readiness work while reusing an admitted transition. Records without this binding fail closed without mutation. This does not implement fulfillment verification, commit or retained-state migration.

Database connection mapping now retains semantic provider provenance for Kubernetes-authored models, queries and streams, so a profile can select local PostgreSQL without silently losing connections. Legacy query/stream graphs missing provenance fail closed; no Secret or endpoint authority is inferred.

Provider-referenced model, query and stream connections now map through the existing selected graph to exact canonical implementations, retaining alias and binding provenance while rejecting private-only, conflicting or missing authorities. Native PostgreSQL streams pass the authoring guard. Runtime admission and CLI dispatch remain separate. See `docs/provider-connection-mapping.md`.

An internal execution-requirements artifact now binds every managed contribution apply and every implementation readiness contract, including external/runtime-only providers, to the resolved plan. It preserves dependency operations and explicit readiness prerequisites. The artifact is required work, not execution evidence or commit authority; coordinator method binding and completion checks remain open.

Already recorded terminal effects can be disclosed through the operational recovery path even when provider observation is unsupported, after current authorization and lease checks. Unresolved effects still require a qualified provider observer; this does not create observation or retry guarantees.

Operational effect observation now captures its provider, lease, revision and authority callback before awaiting. Terminal receipt reads and newly committed observations reauthorize disclosure and check the current lease after asynchronous state work, retaining durable outcomes when disclosure is denied.

Native PostgreSQL runtime connection projection now captures the validated endpoint and artifact directory before asynchronous credential admission, preventing caller mutation from changing the projected destination.

`Database.postgres.local()` now declares a native retained PostgreSQL implementation with unresolved typed configuration and Secret references. A maintained CLI adapter bridges the resolved implementation to native resource planning. Models, queries and streams can retain explicit provider connection provenance without fabricated Kubernetes resources; existing Kubernetes Secret artifacts remain compatible. This is experimental authoring/planning support: canonical CLI execution, admitted runtime endpoints/roles and retained migration remain open. The local development command fails closed with `LOCAL_PROVIDER_UNRESOLVED` when this native provider has no admitted local supervisor execution binding, even when no model consumes it; it cannot report ready with an empty provider plan. Local supervisor startup/reset also preserves another live owner's lease when signal-zero returns permission denied, rather than treating the owner as stale. See `docs/local-postgres-provider-integration.md`.

Generic local reset now refuses native authority, private artifact and released-source custody before teardown. It fails closed on uncertain or unsafe filesystem metadata and removes only known regular legacy records; unknown or concurrently created children remain intact. This closes a destructive reset bypass, not the still-open API-native reset lifecycle.

Command, query and stream gateway wire parsing now rejects duplicate decoded
JSON property names (nested and escape-equivalent included) before callbacks.
One shared parser uses the already pinned Microsoft jsonc-parser library;
streamed bytes, strict UTF-8, nesting and aborts are bounded without a product
parser or new author-facing options. Unique-name inputs preserve existing schema
and admission behavior. Source compatibility/authority controls pass169 cases
and owning types; changed-package and original consumer qualification remain
separate. See [command wire input](docs/commands.md#unambiguous-http-wire-input).

Native PostgreSQL sibling apply now preserves earlier admitted members in the
same Alchemy desired root, rather than submitting a one-member program that
can orphan-delete them. API-side apply uses Alchemy planning and application
without its CLI environment reload; prepared runtime configuration/profile/mode
coordinates are captured before lazy execution. Cohort volume claims are
context-qualified and copied before deferred calls. Real planner/configuration
controls and inert native fence/admission tests pass (29 cases), with owning
types passing. These are source checks, not deployed-provider, retained adoption,
whole application/process lifecycle or changed-package qualification.

Initial canonical transition admission now retains the exact artifact request and original transition ID in operational state. Current deployment-scoped grants are checked before persistence and disclosure. The atomic store can require an empty deployment, including absence of tombstones, preventing fresh admission from silently adopting concurrent or retained state. Coordinator commit/migration and CLI integration remain open.

React command mutations now expose acknowledged transport while their durable result is still pending, instead of showing submitting for the entire wait. A controlled delayed-progress browser regression verifies the two dimensions independently.

React mutation adapters now use one hook sequence for command/runtime operations. Provider and operation changes isolate displayed state; reset and scope replacement prevent late responses from restoring old results. Superseded local command waiters reject without implying server cancellation. See [mutation scope and observation](docs/react-mutation-hooks.md).

Operational deployment execution can now resolve its original identity through retained transition admission under the same lease. Admission requires a current grant for the exact transition, plan, provider method and input digest, with reauthorization before dispatch. Invalid or denied requests do not create admission records; uncertain outcomes retain the existing receipt chain. The explicit-identity internal path remains for callers that already own admission. Canonical CLI coordination remains open.

An internal deployment-operation admission record now retains the original effect identity for a transition/implementation/operation slot under the operational lease. Changed plan digests, provider revisions and causal principals conflict rather than minting another identity. This primitive reuses existing receipt chains; canonical transition creation, CLI dispatch and unknown-outcome recovery remain open.

An internal native PostgreSQL deployment method binds a validated physical plan digest to Alchemy apply through the operational method runtime. It snapshots schema callbacks, rejects changed plan inputs and reports only transaction application. Provider observation, safe retries and consumer SQL readiness are not claimed by this method.

An internal operational deployment bridge supplies lease-scoped Alchemy state and explicit configuration to selected provider methods, reusing the existing effect receipt/unknown-outcome runner. It checks lease authority after awaited authorization and withholds result disclosure after revocation. Native execution can bypass ambient configuration loading; omitted configuration preserves the legacy path.

The native PostgreSQL executor consumes its physical contribution directly. It reconstructs and validates the complete supported resource contract before private-file admission, rejecting altered retention, connection scope, dependencies, claims or unexpected composition fragments.

An internal implementation contribution pass now visits private/shared dependencies before their consumers, using explicitly supplied contributor identities and exact provider versions. It snapshots inputs, retains private operation edges and rejects resource-name collisions across distinct logical declarations. Physical claims remain preview; canonical lifecycle/CLI wiring is not yet complete.

Native PostgreSQL resource composition now derives declaration IDs from an explicit physical contribution containing the Docker volume/container, connection and configuration digests, retention policy and dependency. Private artifact references are captured before asynchronous admission. Canonical CLI assembly remains in progress.

Portable plan validation now rejects external implementations claiming lifecycle ownership over managed physical resources. This check also applies to imported plans independently of compiler attribution filtering.

The public inventory includes the pure search-contract subpath and updated diagnostic ownership. New capability effect-method exports explicitly remain preview while canonical provider integration and qualification are open.

The combined compiler preserves authenticated GET aliases and imported HTTP registrars, validates captured query service identities, uses the task-query protocol credential, and keeps verified workflow scope in model operations. Native edits emit declared lifecycle events atomically and preserve unchanged rows. Shared workflow query descriptors are deduplicated without accepting conflicting definitions. Search/retrieval runtimes consume pure contracts without loading provider-authoring infrastructure. These source repairs still require combined packed-consumer and retained-provider qualification.

Typed HTTP routes can declare `workflowOrigins` and use
`context.lookupWorkflowStart` to inspect an original request after losing its
response. Lookup reuses its original identity under current owner/start authority,
does not execute the origin handler, and exposes status without results or replay.
See [retained admission contracts](docs/workflow-admission-intent.md).

Missing Hatchet run records report `providerUnavailable` from one-shot observation.
Exact admission lookup retains the admission fact while explicitly marking the
observation unavailable, without a fabricated phase or recovery permission.
Authenticated HTTP result polling now also tolerates initial visibility delays on
the same run: after sealed-reference and current-authority validation, the private
gateway returns the retained `Admitted` lower bound until Hatchet exposes the run.
It does not claim execution or completion and does not dispatch another run.

Managed workflow deliveries verify owner-scope integrity before deriving a task
service principal. Child queries retain verified scope without human role copying;
unsigned context-bearing legacy deliveries fail closed. See
[scope and compatibility](docs/workflow-delivery-scope.md).

Generated HTTP workflows implement retained attachment. Gateway run reads/cancellation
require current signed admission and original owner proof; legacy unbound references
fail closed. See the retained workflow admission contract for migration limitations.

An internal workflow admission lookup now reads retained intent under current
start authority without dispatch or result disclosure. Authored HTTP lookup and
legacy reconciliation remain unqualified; see the retained intent contract.

New workflow admissions retain original identity/scope and input equality before converging duplicates. Conflicting and legacy-unbound requests fail closed without replacing history. Existing unbound records require reviewed reconciliation; see docs/workflow-admission-intent.md.

Internal operational recovery now observes existing provider attempts without redispatch. Successful and failed resolutions may retain validated provider evidence; proven absence permits the existing bounded retry policy. Missing receipt IDs, observer outages and malformed observations do not prove absence. Current observation/disclosure authority and epoch/revision checks remain enforced. Canonical lifecycle wiring and live provider qualification are still open.

Provider authors can define a capability method with its effect contract, invocation, observer and declared cancellation implementation. An internal operational attempt runner checks authority around admission, records ambiguous provider outcomes as unknown, and rejects blind redispatch. Lost receipt commits remain explicitly unresolved. Canonical provider wiring and external qualification remain open.

Effect receipt chains can admit a bounded new attempt after proven absence when supplied with the matching retryable provider contract. Logical identity is preserved; reused attempt IDs, exhausted retry limits and mid-attempt identity changes are rejected. Operational receipt replay uses the supplied original contract for retry chains. These checks validate protocol policy; current authorization and external dispatch remain invocation-boundary responsibilities.

The portable effect contract and receipt validators now have one implementation in Core; Operations preserves its existing exports, and deployment adapters consume them through deployment-contract. An internal operational receipt store uses epoch/revision-checked commits and validates complete logical chains on read. This is evidence persistence, not a provider executor or permission to retry an unknown effect.

Native PostgreSQL runtime connections resolve only the restricted account from admitted private artifacts and return an Effect Redacted value. Reserved password characters are encoded before URL construction. The shared state guard now rejects live Effect Redacted values before serialization, in addition to serialized envelopes. Native client transaction qualification passes, while retained external reconnection exposed an upstream Docker bridge reconciliation defect and remains under qualification.

Native PostgreSQL private artifact materialization now lives in the deployment source. Fresh creation claims an owned private directory exclusively; retained admission never regenerates missing credentials or rewrites a changed bootstrap script. The native fixture consumes this implementation and qualifies its artifacts through real database reconciliation and restart. Canonical provider assembly and migration authority remain separate integration work.

Internal native PostgreSQL composition can initialize a restricted runtime role through a fixed stock-image script and separate private credential file. Fresh databases require SCRAM for host authentication, including loopback TCP. Native qualification covers runtime writes, denied administrative access, row-level security and retained data after restart. Initialization settings do not migrate existing volumes; canonical provider wiring and retained application migration remain open.

An internal operational Alchemy StateService now stores resource and output records through epoch/revision-fenced commits, preserving Alchemy encoding and the shared credential guard. Deletion uses tombstones to retain revision history. It is scoped to one deployment and does not adopt legacy file state.

Operational deployment records now commit with a single SQL comparison of the active lease epoch and expected record revision. The shared credential-state guard applies before persistence. This fences these records; Alchemy resource state and external provider effects still need their qualified adapters.

The internal operational deployment path now uses atomic epoch leases through the existing heartbeat runner. Borrowed operational leases are checked before and after callbacks, and contention is bounded by elapsed time. Legacy JSON lease acquisition is unchanged; provider-side fencing and retained-state migration remain separate gates.

An internal atomic local lease store reuses pinned libSQL with transactional acquisition, renewal and release. Persistent epochs survive release and reopening; stale epochs cannot mutate successor claims. Existing deployment state is not migrated or switched automatically. Canonical lifecycle integration and provider-side fencing remain open.

Alchemy lease heartbeats reject expired authority, and malformed persisted timestamps fail closed instead of permitting takeover. Owner checks include the full stack identity. These checks do not replace provider-operation fencing or qualify filesystem takeover races.

Alchemy operation-wide leases accept a stable key/digest identity while preserving the legacy identity type for existing callers. An internal versioned application/deployment-name identity supports provider-binding convergence without making profile or provider configuration part of the state-owner key. Canonical backend and retained migration qualification remain open.

Native local PostgreSQL composition preserves explicit server `maxConnections` through Alchemy container configuration. Deployment paths share the portable capacity validator; client pool sizing remains separate. Canonical local provider/backend qualification is still in progress.

AI provider constructors now participate directly in profiles and support `.identified(...)` through a portable Core declaration registry. Existing application provider metadata uses that same registry and canonical configuration path. Binding maturity remains experimental until downstream qualification.

AI backend constructors accept required typed config bindings for model and endpoint. Portable configuration contracts live in Core and remain re-exported by Applik8s. Authoring does not resolve environment values; runtime and retained-migration qualification remain separate.

Generated AI agents now share the pure deployment installation materializer through `@applik8s/deployment-compiler/installation-materialization`. It resolves TypeKro's canonical, path-guarded nullish defaults without evaluating arbitrary CEL; absent exact optional fields are omitted and literal configurations do not load an installation document. Required provider values and installation-schema validation retain their existing boundaries. This fixes startup with omitted optional inference credential keys without manufacturing credentials.

New local service ports are allocated from 20000–29999 rather than the host's
outbound ephemeral range. Allocations remain reserved and unique; exhaustion
fails explicitly. Existing retained ports are never silently changed. This avoids
the observed default macOS/Linux Docker ephemeral overlap, but is not a guarantee
for custom kernel ranges or arbitrary remote Docker hosts. Docker bind validation
and bounded pre-execution retry remain required.

Owned local JetStream startup supports additive filters on an existing durable
without recreating it or resetting delivery/acknowledgement state. The complete
consumer plan is checked before changes. Filter removal, retry/capacity changes,
concurrent cursor movement and newly matching history behind the delivery cursor
fail closed. Historical replay needs an explicit migration rather than silent
cursor reset; a persistent publisher remains read/verify-only.

Local containers are created before their ports are released for startup. A
confirmed Docker port-bind failure before the entrypoint has ever run retries the
same created container and ports for up to 30 seconds. Other failures and already
executed containers fail without this retry. This accommodates transient conflicts
in a separate Docker host namespace; host TCP reservations alone do not protect it.

The local supervisor reserves assigned TCP ports until each workload starts,
including sequential startup and affected-resource reload/reconciliation. Retained
ports fail explicitly when occupied rather than silently changing endpoints.
Endpoint declarations preceding their port declarations now reuse one allocation.
Reservations are released immediately before native spawn or Docker run; Docker
still has a short non-atomic interval before binding.

Local supervisor subprocess failures no longer include command arguments or raw
process output. Docker environment values, echoed migration input and credentials
cannot enter errors through this runner. Exit codes and termination signals remain
available; successful driver output and ignored-failure probes are unchanged.

Bounded model reads and transaction-participant queries allow one lookahead row
beyond a 100-record selection. Limits outside 1–101 still fail before SQL; equality
filtering and visibility semantics remain enforced. Consumers can detect overflow
instead of silently selecting an incomplete authority set. JSONB containment
filters use the provider JSON encoder, preventing object predicates from being
double-encoded as strings and incorrectly returning no matches.

HTTP factory handlers retain captured parameters used inside braced control-flow
conditions. Method recognition now uses Acorn rather than interpreting `if` and
`while` conditions as parameter declarations. Real object methods remain supported.
See [HTTP factory callbacks](docs/http-factory-callbacks.md).

Generated product starters now configure the existing callback instrumentation
plugin for Vitest and declare `@applik8s/vite` directly as a development dependency.
Application imports retain authored authorization helpers during tests. See
[application declaration tests](TESTING.md#tests-that-import-application-declarations).

Compiler-owned HTTP query gateways now follow their callers' effective namespace
when application placement is omitted. Explicit gateway choices and Secret isolation
remain enforced; conflicting caller namespaces produce a placement diagnostic.
See [namespace defaults](docs/http-native-query-admission.md#namespace-defaults-for-compiler-owned-receivers).

Compiler-inferred HTTP query receivers now resolve missing authentication after
assembly profile selection, allowing modular applications to supply identity in
local deployment profiles. Missing or ambiguous identity still fails compilation;
explicit gateway choices remain unchanged. See [profile identity](docs/http-native-query-admission.md#modular-applications-and-selected-profile-identity).

Typed signals support optional retained `actionBindings`: action payload fields can
be bound to immutable issuance input before a pending wait is consumed. PostgreSQL
checks the stored map under the resolution lock, including replay. Existing issuances
remain unbound. See [binding semantics and qualification](docs/signal-action-bindings.md).

Workflow callables and `.start` now share canonical authorizable metadata and retain
it through graph materialization. Generated root gateways check explicitly classified
start policy against the original admitted caller, including replay; raw provider
fallback is rejected for classified authored calls. This source repair is pending
managed-runtime and packed-consumer qualification. Follow-up/result/signal isolation
remains open; see [workflow admission status](docs/workflow-start-admission-repair.md).

Shared JSON Schema validation now accepts and preserves absolute root `$id`
identifiers while enforcing instance constraints and local references. Embedded
schema resources and external references remain unsupported rather than silently
resolving against the wrong root.

Callback closure discovery now captures helpers referenced through spread syntax,
preventing generated model policies from failing with a missing private helper.
See [callback dependency capture](docs/isolated-application-discovery.md).

Attach-only HTTP Job callbacks now retain their owning runtime handle during
dependency discovery, including imported result/cancellation handlers. See
[attach-only handlers](docs/local-finite-jobs.md#attach-only-http-handlers).

Generated HTTP Job handles now bind after runtime initialization, preventing a
startup crash while preserving lazy request-scoped admission. See
[HTTP job startup](docs/local-finite-jobs.md#http-job-binding-startup).
The job admission telemetry hook is emitted only when observability is configured.

Local exported-job schedules now declare and resolve their durable controller via
supervisor runtime endpoint bindings, preserving signed admission and occurrence
identity. See [local scheduled jobs](docs/local-finite-jobs.md#local-scheduled-job-dispatch).

Generated local jobs now honor assembly-profile persistence, concurrency and
retention settings. Direct provider configuration remains supported. See
[profile qualification](docs/local-finite-jobs.md#assembly-profile-configuration).

Local finite jobs reserve stable logical intent separately from execution scope.
Retries under changed context or authority conflict before dispatch; PostgreSQL
preserves historical scopes and serializes schema upgrades. Stop old writers before
upgrading. See [migration boundaries](docs/local-finite-jobs.md#stable-intent-across-context-and-authority-changes).

Durable job workers now serialize asynchronous storage claims across admission and
polling wakeups, preserving configured worker concurrency. See
[claim-loop regression](docs/job-worker-claim-serialization.md).

Local finite-job artifact generation and supervisor wiring now reuse the PostgreSQL
durable worker kernel. Generated job-controller follow-up actions require the
original caller scope; update controller and caller artifacts together. See
[local job qualification](docs/local-finite-jobs.md); installed acceptance remains open.

Typed HTTP handlers now retain declared native-query dependencies and delegate
bounded snapshots to the query gateway with their original admitted principal.
Unexposed handler queries receive private gateways automatically; HTTP delegation
uses separate admission credentials and private receivers reject unsigned reads.
Explicit entrypoint query exports supersede inferred private placement without
publishing private sibling queries.
See [HTTP native query admission](docs/http-native-query-admission.md); exact
installed consumer qualification remains open.

Installation builder values and callbacks now infer validated ArkType output types,
including nested defaulted fields. See [installation types](docs/installation-schema-output-types.md).

Authenticated model commands now reserve a stable intent across context-digest
changes, rejecting conflicting retained scopes before publication. Native and
compiled migrations preserve historical admissions; upgrade requires stopping old
writers. See [retained replay semantics](docs/local-context-scope.md#durable-command-intent-across-context-changes).
Exact packaged upgrade qualification remains open.

Local supervisor credential storage now preserves retired generated keys for
rollback/migration while projecting only current-plan bindings. See
[retained context storage](docs/local-context-scope.md).

Owned PostgreSQL providers now support validated explicit connection capacity in
local and CNPG provisioning. Agentic profiles carry the same setting through both
provider paths. See [connection capacity](docs/postgres-connection-capacity.md).

Local HTTP and reactive workers now share the application context credential,
matching compiled Secret identity and allowing owner-scoped change visibility.
See [local context scope](docs/local-context-scope.md).

Local workflow command callers now receive their exact processor-owned event-log
binding through the shared workload dependency resolver. See
[command caller projection](docs/local-command-caller-provider-projection.md).

Synchronous selection-backed Model.view declarations now materialize bounded rows
through the maintained query selection runtime while retaining view identity.
See [native selection views](docs/native-selection-views.md).

Local restricted-role upgrades now preserve access to bootstrap-owned retained
application namespaces and their relations, including existing search storage.
System, extension-owned and separately owned namespaces remain excluded.

Identity callbacks can explicitly reject authentication with
`ApplicationAuthenticationRejectedError`; typed HTTP and query HTTP return 401
while unrelated provider failures remain errors. See [identity evidence](docs/identity-provider-evidence.md).

Supervised Vite hosts now use the allocated IPv4 loopback listener and reject
port fallback. See [listener binding](docs/local-vite-listener.md).

Restricted local PostgreSQL runtime roles retain schema creation within their
dedicated database, allowing search and managed-model initialization without
superuser, BYPASSRLS or database-creation privileges.

Create commands now retain a deterministic identity-conflict rejection when an
existing target is hidden by RLS. Typed HTTP returns 409 without exposing the row.
See [create conflicts](docs/native-command-create-conflicts.md).

Local hosts have a bounded 180-second cold-start readiness allowance for graph
discovery and initial server transforms. Successful HTTP health is still required.

Managed local PostgreSQL now separates bootstrap/migration credentials from a
restricted application runtime role, allowing FORCE RLS to enforce owner policies.
The supervised local runtime identity was removed with the legacy `local` supervisor target (November 2026).

HTTP and host admission storage now becomes an explicit compiler-owned deployment
dependency, including routes without model capabilities and legacy identity hosts.
See [local provider projection](docs/local-http-provider-projection.md).

Native command calls validate durable authorization admission before publishing or
returning a retained result. A restarted public gateway may reauthorize the same
command identity when only receipt/principal evaluation timestamps and the receipt ID
changed; all durable authority evidence remains exact. Typed HTTP maps conflicting
intent to 409. See
[native command replay admission](docs/native-command-replay-admission.md).

Vite now isolates application discovery in a short-lived compiler worker, releasing
authored module/schema caches before hosting. Metadata and failure semantics are
preserved. See [isolated discovery](docs/isolated-application-discovery.md).

Typed HTTP provider-evidence admission now uses the maintained keyed context digest
shared with native queries, allowing native command binding without weakening
authority or reserved-context validation. See [identity evidence](docs/identity-provider-evidence.md).

Application hosts now forward exported typed HTTP handlers by authored method/path
alongside canonical runtime URLs. Native GET aliases no longer intercept declared
writes on the same path. Start middleware uses the same path-ownership predicate.
See [authored HTTP forwarding](docs/authored-http-route-forwarding.md).

Local application hosts now receive an explicit supervisor-owned loopback `HOST`
alongside their allocated port. Strict standalone host validation remains enabled;
provider bindings cannot override the listener address.

Shared command processor validation now resolves its representative connection
domain lazily, avoiding repeated full-handler graph scans during application
authoring. Connection-domain mismatch and unresolved-runtime rejection are unchanged.

Local typed HTTP workers now receive provider bindings from their declared route
dependencies, including native model databases. Unrelated model database aliases
are excluded. See [local HTTP provider projection](docs/local-http-provider-projection.md).

Agentic Start accepts an explicit `developerInference` factory for managed or external
real inference. Compatibility and assembly profiles honor the same binding; rejected
configuration does not trigger a fallback.

Agentic Start developer assembly preserves configured inference endpoint, model
and credential references instead of selecting a fixed hosted model. See
[inference configuration](docs/agentic-inference-configuration.md).

Native model operations used through typed HTTP handler bindings now receive
internal HTTP policy classification without publishing model command endpoints.
Explicit restrictions and external exposure checks remain enforced. See
[native model HTTP authority](docs/native-model-http-authority.md).

Local development no longer requires a package build script merely to locate its
runtime working directory; compiler-emitted API hosts can start directly.

Generated agents and workflow health servers now honor supervisor-assigned runtime
ports and reject invalid overrides. See [listener bindings](docs/local-runtime-listener-ports.md).

`IdentityProvider.fromEvidence` separates verified provider facts from canonical
application admission. Generated local/web hosts, native queries and typed HTTP
admit evidence through current runtime authority, reject provider-authored revision
fields, and require a consistent authority store. Existing `from` remains compatible.
See [identity evidence](docs/identity-provider-evidence.md).

Local API-only applications with an explicit managed ApplicationHost now emit a
bundled Node Fetch host without requiring a Vite artifact. Its source and digest
are recorded for the supervisor; existing web builds keep their host path.
See [the host contract and qualification limits](docs/local-standalone-application-host.md).

`IdentityProvider.from` and `ApplicationHost.managed` now return inspectable
capability implementations accepted by assembly profiles. Identity metadata retains portable serialized callback contracts and their digests,
as well as the original functions and private database dependency through named
implementations. Selected profiles materialize before public gateway/host validation.
Explicit profile builds save the completed runtime graph for local readers, retain
a separate authored graph, and record the selected profile in the manifest. This repairs constructor/profile
compatibility; installed starter and host qualification remain separate.

Local workflow task object stores and projection rebuild artifacts now receive
their declared provider's bucket, region, prefix and endpoint bindings. Workers
with multiple storage credential authorities fail planning rather than silently
using the first provider. Unrelated application processes receive no task bindings.

The native query HTTP gateway supports explicit read-only GET path bindings through
its existing snapshot admission boundary. JSON query input is bounded and validated;
ambiguous parameters and non-GET methods on those paths are rejected. Native `app.http(...).get(name, path, query)` aliases preserve the original query
operation and lower to its generated gateway; host routing and packaged starter
qualification remain open. See [GET transport](docs/native-query-get.md).

Generated local HTTP and scheduled workflow calls now use explicit compiled
caller/workload metadata, brokered per-caller credentials and allocated loopback
gateway endpoints. Local workers use retained local coordination and credential
authentication; Kubernetes workers retain TokenReview and coordination leases.
The shared local operator process requires separate capability routing and is
rejected when such a workflow caller cannot be bound independently. Full local
workflow execution/recovery qualification remains open.

Local workflow coordination can reuse the retained resource authority through
the maintained server adapter. Its lease transport preserves version conflicts,
UID-fenced deletion, bounded paging and restart recovery. A caller authentication
helper accepts only distinct credentials covering the exact admitted caller set;
compiler and supervisor integration remain in progress.

The retained local resource authority now rejects stale replacements and fenced
deletions, serializes mutations through persistence, and publishes state/watch
events only after successful storage. Failed writes leave retries usable. Local
operator apply carries the observed resource version instead of overwriting a
concurrent update.

Local development now starts the application actor host before routed receivers
that depend on it, including indirect callers. Endpoint bindings and caller
authority remain unchanged; independent receivers still start before the host.
This removes a generated startup cycle without disabling cycle validation.

Local Hatchet startup now waits for the provider's HTTP readiness check before
creating worker credentials. An open Docker TCP port no longer races database
migration and initial authentication configuration.

Managed local PostgreSQL model, authority and signal connections now use the
database provisioned by the local container. Remote target names and deferred
profile expressions no longer become literal local connection database names.
External PostgreSQL projections continue to use their declared connection.

Generated command gateways, actor-backed query gateways and typed HTTP operation callers now share one EventLog authority resolver with deployment planning. Local and AWS provider selection retains that exact publisher dependency and rejects missing or ambiguous authority; unrelated read-only workers do not inherit it.

Local startup and rebuild now resolve nested installation-profile values through the existing deployment CEL resolver. Stream/checkpoint workers retain their exact declared PostgreSQL connection authority even when they do not invoke a model operation.

Native PostgreSQL migrations recognize complete enum additions at Drizzle statement boundaries and commit preparation phases before later enum use. Phase receipts preserve the original source digest, permit retries after later failure, and reject edited partial history. Ordinary migrations retain one transaction.

Compiled migration artifacts now retain the exact database provider identity and a separate digest of executable SQL bytes. Ambiguous migration authority fails compilation, providing a checked boundary for local migration execution.

Local startup now verifies migration SQL paths/digests and executes it inside the exact managed PostgreSQL provider before dependent workers start. Rebuilds carry updated migration identities; failed initialization prevents dependent startup. Migration Job identity now covers compiler execution SQL as well as source history.

The semantic-completion foundation now defines provider-neutral effect
contracts and append-only receipts in `@applik8s/operations`. Providers state
their real fencing, idempotency, observation, retry, cancellation, and
compensation guarantees; managed runtimes preserve one logical identity and
represent interrupted provider acceptance as an honest unknown outcome until
observation or authorized operator disposition resolves it.

A machine-readable foundation gate records v0.7.1 as the exact released
active-state migration baseline. The unpublished v0.8 engineering line is
included in v0.9 rather than presented as a fictional release. Deployment-state
writes use an exact v0.7.1 compatibility decoder, durable migration state,
and one operation-wide Alchemy lease. The executable release fixture extracts
the immutable v0.7.1 tag and proves direct and KRO in-place UID preservation,
target readiness, and TypeKro-owned deletion before v0.9 release evidence is
accepted.
The same gate consumes a generated public-contract inventory derived from all
publishable package manifests, export maps, TypeScript module exports, and
typed diagnostic positions instead of maintaining a second manual API list.

Provider assembly now has a deterministic, target-free implementation-plan
contract. Reused values produce one node with every consumer edge; inline
dependencies derive identity from their parent and typed slot; named identity
survives source movement. Resolution preserves required guarantees and private
provider authority and fails before mutation on ambiguity, missing bindings,
capability mismatch, wildcard access, or dependency cycles.

The development-only `@applik8s/testing` package now owns the first
source-native `journey()` contract and local runner. Journeys call public
application admission with explicit fixture identities, produce versioned
portable results, block unsupported provider semantics instead of skipping,
and clean external fixtures in lease-scoped reverse dependency order. Handler
and cleanup deadlines settle even when user callbacks ignore cancellation;
unsafe evidence fails closed and is never returned.

Journeys now admit typed application fixture requirements before the handler,
return immutable fixture owner/identity/lease evidence, and block precisely on
rejection. The browser contract adds optional verified native selection by
accessible target and value or exact visible text. Journey action evidence
bridges the public command handle, whose retained command ID and idempotency key
can recover a lost acknowledgement through identity-only durable-result
reconciliation without a second publication.

Deployment migration now has a versioned, deterministic read-only proposal in
`@applik8s/core`. It accepts only an exact release record matching the
loaded codec, maps every legacy node by semantic and canonical physical
identity, and explains fenced handoff, migration-exclusive replacement,
retirement, retained data, shared ownership, and external bindings. Ambiguous
or incompatible mappings remain blocked with `mutationAuthorized: false`.
The deployment CLI now requires the explicit `--migrate-from 0.7.1`
acknowledgement, preserves the exact source graph before compilation replaces
it, and resumes interrupted handoff from compare-and-swap state.

Canonical `ApplicationPlan` artifacts can now embed the recursive concrete
implementation plan selected by profile DI. Capability resolutions link to
canonical implementation identities; validation, deterministic serialization,
diffing, text explanation, graph rendering, deployment compilation, and final
compiler artifact emission preserve implementation nodes and their private or
reused dependency edges without granting callback authority.

The v0.9 documentation product now has a real Astro/Starlight static-site
skeleton under a versioned preview path. Its first user-facing primitive guide
explains direct operation calls, provider-owned effect contracts, append-only
receipts, and honest unknown outcomes without introducing an `operation()` or
`effect()` registrar. The site builds a same-origin Pagefind index, carries an
explicit preview/no-index marker, links implementation plans, journeys, public
contracts, and migration safety, and is enforced by `check:v09:docs`. This
closes the documentation-skeleton gate; clean-context alpha.1 review remains
independently open.

### Included unreleased v0.8 engineering line

The capabilities below were developed under the v0.8 milestone but were never
published as v0.8.0. They ship as part of v0.9.0 and do not establish a v0.8
compatibility or migration baseline.

Search projection synchronization now distinguishes filtered change-source
pages from direct change application. A source page may contain gaps from
unrelated models and, once exhausted, advances the projection through its
shared committed-log high watermark. Direct `apply()` remains strictly
contiguous. Deterministic and PostgreSQL runtimes share this behavior, including
rebuild catch-up, so a quiet filtered index does not remain permanently lagging.

Function-native workflows with explicit task capabilities now remain
single-step effect workflows even when their compiler-captured closure invokes
ordinary child workflows. This preserves the authored retry, capability,
identity, object-store, and accounting boundary and prevents effectful handlers
from being misclassified as deterministic orchestration.

Graph validation now recognizes a function-native model write transaction as
an authenticated consumer of its task service identity. Read-only model scopes,
object stores, and callable providers remain separate authority boundaries and
do not justify an otherwise unused service principal.

Function-native graph validation now accepts several writable models when the
compiler has selected one writable primary and all writes share one required
PostgreSQL transaction authority. Missing, read-only, nonparticipant, ambiguous,
and cross-authority primary/write bindings continue to fail closed.

Generated workflow-gateway admission now consumes Kubernetes token-review and
lease primitives through a focused `@applik8s/runtime-kubernetes` export. Clean
isolated application installs no longer need an undeclared direct dependency
on the runtime adapter's private Kubernetes SDK.

The native TanStack physical-call middleware now accepts an optional
application-owned pre-dispatch admission. Durable applications can atomically
admit a new call, join an equivalent call before deciding, replay bounded
retained output without invoking the provider, or reject an unsafe redispatch.
The existing sink remains the provider-neutral observation boundary; leases,
budgets, accounting, reconciliation, and product terminality remain
application-owned.

Task-local object-store credentials now accept installation-derived Secret
names and namespaces. The authoring boundary normalizes them into portable
graph expressions before validation, preserving profile-specific
least-privilege credentials instead of forcing one Secret identity across all
deployments.

Workflow tasks can now declare the maintained Usage module's
`usage.providerAccounting` handle. The compiler injects a provider-neutral,
scope-bound accounting capability backed by the task's selected PostgreSQL
authority, so retries preserve one provider-call identity without exposing raw
store construction to application code.

Function-native HTTP routes now retain captured object-store bindings in the
public application graph and dependency edges. Deployment planning can prove
the route's object-storage access and place credentials without rediscovering
serialized callback internals.

Model queries and views now accept the SDK's normalized schema sources as
first-class typed contracts, including structural JSON Schema, while preserving
ArkType behavior. Reusable application modules no longer become invariant in
an unrelated root Application CRD spec. Agentic Start also accepts custom,
non-empty inference Secret keys and carries the selected key into both managed
and external Envoy AI Gateway bindings.

- The inherited release automation separates cluster-free local qualification from
  target-live actor qualification and originally required an unreleased-v0.8 exact-commit
  evidence packet. The packet independently binds real AWS, Cilium-enforced
  Kubernetes, ClickStack/scheduling/Celld lifecycle, anonymous multi-architecture
  Celld operator image, and generated-product browser receipts; the tagged
  release fails closed on missing, stale, widened, or foreign-commit evidence.

Function-native schedules captured by deployed event processors now hydrate the
same typed `.schedule()` and `.unschedule()` handles used locally. Generated
processors forward an admitted, schema-validated management request to the
dedicated schedule-control service; no provider client or scheduler credential
enters application callbacks. The canonical desired-state authority replays
every active projection after restart, so Kubernetes, Hatchet, and EventBridge
adapters repair provider drift even after an earlier successful projection.
OrbStack receipts cover event-driven Kubernetes create/update/restart-repair/
remove and a real generated occurrence Job that reads Kubernetes' authoritative
CronJob scheduled timestamp through exact `jobs/get` RBAC before completing the
durable handler receipt. The admission container runs as the pinned image's
non-root user under the generated hardened security context. Hatchet evidence
adds fixed and dynamic firing, dynamic replacement, disable, deletion, exact
one-time timestamps, two schedule-control pod replacements, the existing
durable-workflow recovery packet, and leak-free teardown.

Generated Hatchet schedule-control workers now bundle the SDK's heartbeat
implementation as one ESM-safe file and decode the same canonical workflow
transport carrier used when recurring schedules are projected. The OrbStack
release receipt proves a real fixed schedule fires, survives deletion of its
Hatchet cron plus replacement of the complete schedule-control pod, repairs the
provider projection, fires again through the PostgreSQL occurrence authority,
and tears down without retained test resources.

Celld worker artifacts now consume Applik8s telemetry through the focused,
browser-safe runtime subpath. The compiler regression also rejects Node or
Kubernetes client dependency leakage from the emitted worker.

The CelldFleet admission contract now accepts both published
`repository@sha256:...` artifacts and immutable digest-only local-engine image
IDs, while continuing to reject mutable image tags.

Chirp now declares every package root imported by its target-portable generated
gateway, including the local, AWS, and Kubernetes schedule adapters, so clean
production installs no longer rely on transitive workspace hoisting.

Deployed schedules now run in one dedicated schedule-control workload for both
hosted and workflow-only applications. The TanStack/Vite web host embeds the
deterministic scheduler only during local `serve`; production web artifacts do
not contain schedule execution code or AWS, Kubernetes, or Hatchet scheduler
providers. Chirp's production build verifies this boundary while retaining the
same function-native schedule declarations.

Qualified scheduler tokens now retain their intended type-safe selection
semantics across discovery, runtime generation, callable-provider hydration,
credential placement, and deployment planning. A named concrete Hatchet
scheduler runs in the dedicated schedule-control workload; only a qualified
unresolved `target-selected` scheduler is treated as externally executed. The
clean packed-consumer gate proves that provider credentials reach exactly one
Deployment—the schedule-control worker—and never a web host.

The deployment compiler now publishes a focused `/runtime-access-parity`
subpath. TypeKro materialization uses that pure validator without importing the
compiler umbrella, while the module-boundary gate permits only the exact core,
integrity, schedule-authority, and provider-composition seams used by v0.8.

The Vite integration keeps target-specific AWS, Hatchet, Kubernetes, and
DuckDB server runtimes external at their package boundary. A portable gateway
therefore loads the selected provider without embedding every provider SDK in
the relational web artifact.

The unreleased v0.8 engineering line made one semantic application graph portable across local, AWS-local,
AWS, and Kubernetes targets. It adds the canonical ApplicationPlan, persistent
local supervision and Builder portal, Alchemy-owned AWS deployment, inferred
runtime access, provider-neutral OpenTelemetry, function-native schedules,
immutable lakehouse publication/query contracts, and durable actors with local
and celld runtimes. Agentic Start, Chirp, and GuestBook remain the maintained
acceptance applications. Real-target qualification remains mandatory before
the release is tagged or published.

That engineering candidate included fail-closed plan serialization, known-secret
canaries across canonical/AWS plans and the independent Builder, a released
v0.7.1 source-and-export migration fixture, and an engineering-line-specific synthetic
performance/cost history. Those are local evidence only: retained-data
OrbStack migration, MiniStack, real AWS, and distributed celld qualification
remain explicit release blockers until exact-commit live evidence exists.

Local development now consumes the compiler's reload-group contract instead of
stopping every dependency for an ordinary source edit. The CLI watches authored
source while excluding generated output, rebuilds and validates the production
semantic graph, and reloads stable application-process topology while preserving
ports, generated credentials, provider containers, and retained volumes. The
supervisor also monitors unexpected process and container exits and attempts a
bounded recovery before surfacing terminal failure. Local structural topology
changes reconcile dependency-aware add, update, and removal under the active
lease and restore the previous healthy plan after a failed replacement.
AWS-local structural changes remain fail-closed. The complete packed generated-
application lifecycle is now qualified: an npm-packed Agentic Start and CLI
start a real TanStack application, preserve its URL through source and graph
changes, recover killed child and supervisor processes, retain object-store data,
and remove state and volumes on reset. Generated applications no longer need to
declare compiler, TypeKro, or esbuild merely so compiler-owned discovery can run.
The shared TanStack adapter also exposes `/-/healthz` and supports hosted graphs
without an application HTTP gateway while still hydrating a present gateway
fail-closed.

The independent Builder now binds visual product context to the current
canonical `ApplicationPlan` revision. Generated Agentic Start surfaces expose
opaque semantic provenance IDs; the loopback daemon—not browser-authored
paths—resolves those IDs into redacted source, graph, operation, and physical-
plan attachments. The bridge obtains the current source digest immediately
before capture, rejects stale or replayed selections, persists named referents
through daemon restart, and remains available while the generated application
is broken. Reviewed plans still require exact approval classes, optimistic file
digests, required validation evidence, and agent-owned undo.

Kubernetes provider qualification and runtime credentials are now consistent
with physical deployment. The maintained Envoy AI Gateway, OpenSearch,
notification, payment, and structured-generation adapters carry explicit
Kubernetes guarantees. Framework-generated application Secrets opt into exact
runtime projection; provider-infrastructure Secrets such as the Envoy MCP seed
remain infrastructure-only unless their contributor explicitly declares
`runtimeKeys`. Embedded callable implementations are represented as embedded
runtime-access targets instead of fabricated network dependencies.

Kubernetes dynamic schedules now enforce a configurable active-CronJob ceiling
(100 by default) in the canonical desired-state transaction. The provider
rejects high-cardinality definitions before projection, serializes concurrent
capacity changes across PostgreSQL reconcilers, and releases capacity through
the same authority during removal instead of counting eventually consistent
CronJob listings.

AWS-local now carries a versioned emulator capability boundary rather than
inheriting the entire real-AWS matrix. Native S3, SQS, and ECR pass the pinned
MiniStack lifecycle, including drift repair, configuration update, persisted
restart, output restoration, and teardown. Kinesis remains native on real AWS
but fails during AWS-local planning because MiniStack `1.4.20` lacks
`ListTagsForResource`. The same live gate corrected SQS duration mapping so
planned seconds cannot be interpreted as Alchemy's bare-number milliseconds.

Kubernetes actors now use the independently consumable
`@applik8s/celld-operator` package. TypeKro and Alchemy own the shared operator
bootstrap, external dependencies, immutable artifacts, and each `CelldFleet`
custom resource; the operator exclusively owns the fleet StatefulSet,
Services, deployment Job, network policy, disruption budget, status, and
restart-safe finalizer. The ordinary Applik8s actor-provider path infers this
installation, while `/typekro` and `/testing` subpaths support direct platform
consumers. Live OrbStack evidence covers two fleets sharing one bootstrap,
current-generation artifact proof, idempotent turns, pod-loss recovery,
scaling, controller restart, child repair, retained durable data, and
fleet-first deletion. The same vertical now performs a real immutable Worker
upgrade and reverse rollback, checks the runtime-reported manifest at every
generation, and proves actor state survives both directions. Historical Celld
deployment Jobs are replayed before a rollback StatefulSet advances, because a
past completion receipt cannot prove that its artifact remains active after a
later deployment. OrbStack now also proves an official Celld v0.2.1 to v0.3.0
replacement transition and reverse version rollback, with StatefulSet identity
replacement and actor-state continuity. The release remains blocked on
publishing and anonymously pulling the multi-architecture operator image plus
only publishing and anonymously pulling the multi-architecture operator image.
A second immutable operator build now upgrades in
place while every controller pod is deliberately removed; the two-replica
Deployment recovers on the new image, the existing fleet remains ready, actor
state is preserved, and the complete application teardown remains leak-free.
The same production deployment path migrates a live, pinned prior CelldFleet
structural schema revision to the current revision while two persisted fleets
remain admitted and ready.

Durable root-workflow admission now has a provider-neutral, configurable replay
window and bounded compaction policy. Generated Hatchet gateways page through
their Lease authority, preserve in-flight and recent runs, verify terminal or
missing provider state, and delete expired records with UID preconditions. The
live OrbStack workflow receipt now exports over custom-CA OTLP and proves the
workflow/task retry link graph through worker replacement, cancellation, and
managed teardown. External OTLP Secret projections are also represented in the
canonical runtime-access envelope for every generated JavaScript execution
boundary that receives them.

Function-native operations now create one synchronous semantic telemetry child
at the framework-owned execution seam. The same contract identity survives
direct calls, extracted handles, and module-local helpers in generated HTTP and
workflow/task workers as well as transaction-local and compiler-owned atomic
execution. Provider calls, model mutations, processors, and AI tool calls keep
their distinct semantic owners, avoiding duplicate spans and author ceremony.

Native model mutations now have one complete framework-owned telemetry
boundary. PostgreSQL spans begin after durable replay detection and cover
handler execution, pre-commit authorization, authoritative persistence,
transactional outboxes, typed rejection, and deterministic database retries.
Generated Kubernetes create commands use the same semantic model boundary at
their admitted mutation seam without asking application authors to instrument
their models.

## v0.7.1

v0.7.1 corrects the released-compiler and clean-consumer boundary discovered
while qualifying v0.7.0. The compiler now derives the immutable operator-host
tag from its own package version instead of carrying a release-specific
constant, and the published-artifact smoke installs the intentionally separate
`@applik8s/cli` package before invoking the `applik8s` executable. This makes
the host image, compiler output, npm package graph, and release evidence agree
at the same version and prevents future release lines from silently retaining
an older runtime host.

The v0.7.0 GitHub Release was intentionally withheld after the clean consumer
gate exposed the stale host default. Use v0.7.1 for the complete v0.7 release.

## v0.7.0

v0.7 makes model reads function-native without collapsing their lifecycle
semantics. Promoted relational, analytical, and Kubernetes models now expose
`Model.query(contract, implementation)` for one-shot authorized snapshots and
retain `Model.view(contract, implementation)` for persistent,
invalidation-aware observation. Named implementations provide deterministic
operation identity, and the application graph records `query` versus `view`
while reusing the established schema, provider, authority, dependency, budget,
compiler-capture, and generated gateway machinery.

The function-native model now extends across ordinary callable operations,
agents, typed HTTP routes, event and frozen-batch processors, durable workflows,
and one-shot signals. Managed closures infer the application handles reachable
through local helper graphs; durable execution preserves the initiating causal
principal without inheriting its authority. Signal issuance is an application
event and a serializable capability: authorized browser consumers hydrate the
exact instance, submit only action input, and receive a one-shot outcome whose
actor and authorization receipt are derived by the framework.

The independently built Identity Start keeps exported-agent chat, durable
review signals, account admission, and the operations control center in one
browser acceptance application. Its reviewed JavaScript ceiling is 160 kB
gzip after the TanStack AI 0.44 protocol upgrade; the release gate measured
154,250 bytes and continues to reject server-only package capture.

Generated callback capture preserves typed model deletion just like create,
update, and read operations, including calls reached through application-local
helpers. Generated query and search workloads lower runtime-safe helpers to
focused package entrypoints instead of initializing the authoring umbrella or
TypeKro inside application containers. Durable command progress authenticates
the current principal and revalidates current result-read authority against the
persisted admission receipt. An operation may therefore consume the mutable
workspace context that admitted it without making its signed terminal result
unobservable; unrelated requests continue to reject stale workspace selectors.

Committed model lifecycle handlers can await ordinary CRUD operations against
the same PostgreSQL authority. The call returns its typed provisional snapshot,
and the framework commits or rolls back the source callback, nested model
writes, command results, history, transitions, and outboxes as one transaction.
Unawaited direct operations and cross-authority composition fail during
discovery or compilation; `context.send(...)` remains the explicit post-commit
asynchronous boundary. Named lifecycle callbacks no longer require an empty
options object: `Workspace.on.create(createOwningMembership)` is canonical.

The maintained Agentic Start is generated over the pinned official TanStack
scaffold. It provides a responsive source-owned light/dark shell, public
identity and recovery routes, persistent workspace onboarding, resumable
conversations, maintained revisioned Documents, immutable Artifacts, durable Inbox,
provider-neutral billing and usage, account security, bounded product export
and deletion controls, and redacted operations integration. Starter remains
credential-free; explicit `.env` values remain valid in development and
production. Plain Vite development receives only deterministic framework-owned
fallbacks and never deploys infrastructure implicitly. CLI plan/deploy/destroy
remain the Alchemy and TypeKro lifecycle boundary.

Agentic Start now has an enforced source-ownership boundary. Product nouns,
policy, provider selection, branding, shell, routes, Documents, Inbox/reviews,
Library presentation, and account/workspace lifecycle choices remain generated
source. Provider-neutral billing contracts, artifact transfer/query helpers,
canonical TanStack conversation persistence, browser-safe operational-health
reduction, and generic lifecycle request/progress storage live in maintained
packages. The packed-consumer gate generates, migrates, discovers, compiles,
typechecks, tests, and production-builds the clean application so extraction
cannot hide undeclared dependencies or leak server packages into browser chunks.

The public package surface now has one authoritative package and module catalog.
It explains all publishable boundaries, distinguishes similarly named runtime
and deployment integrations, and is checked against package manifests so new,
removed, duplicated, or undocumented packages fail the release gates. Agentic
Start acceptance is likewise a self-contained, versioned product contract.

Generated product UI now uses a source-owned shadcn/ui substrate rather than
an Applik8s-specific component system: Radix primitives, CVA variants, the
canonical `cn()` utility, Lucide icons, and Tailwind animation utilities back
the maintained controls. ReactMarkdown and GFM replace the handwritten
Markdown renderer with raw HTML disabled, and axe-powered Chromium, Firefox,
WebKit, and mobile qualification covers the core product, builder, billing,
and operator journeys.

The product journey no longer exposes framework acceptance fixtures to ordinary
members. Review requests originate from real Documents and workflow decisions
advance their lifecycle. Outcome-driven onboarding follows creation, revision,
review, and publication. Published application-owned Agent Profiles are resolved
inside managed agent execution, while admitted Knowledge Sources augment new
runs through the same causal-principal boundary. `@applik8s/documents` carries
the reusable document/revision schema so generated applications extend a
maintained contract instead of copying a body-only table.

Application-owned Agent Profiles can select from a typed tool catalog through
`selectApplicationTanStackTools(...)`. The adapter resolves catalog keys back
to compiled operation identities, returns ordinary TanStack tools, and fails
closed when configuration names an unknown, duplicate, or unhydrated tool.

Agent definitions may now select an application-declared `trustedContext(...)`
as their durable scope. The admitted value consistently scopes conversations,
runs, and usage for collaborative agents, while omitted scope preserves the
personal causal-principal behavior. This is a persistence seam, not a tenancy
system: applications still own workspace identity, membership, and admission.

Publishing a Document now produces a real immutable object-backed Artifact,
while the product keeps editable Documents and immutable Artifacts as distinct
destinations. The generated workbench includes execution-effective Agents,
bounded Knowledge imports, redacted provider Integrations, durable
revision-bound Evaluations, complete catalog-version creation, workspace role
management, and guided Launchpad verification. Maintained Artifacts and
Evaluations also preserve their native model facets in emitted declarations,
so packed consumers keep the same `.view()`, lifecycle, and operation surface
as source consumers.

The release remains gated on the exact generated product, Chirp, and profile
acceptance paths. A final tag must additionally prove the route matrix, durable
decision reload/recovery, application-operator authority and read-only
Launchpad evidence, packed generation, cross-browser/accessibility behavior,
and graph-backed OrbStack teardown for the exact source candidate.

TypeKro 0.33.7 removes the previously nested `js-yaml` 4.1.0 installation and
updates the constrained dependency graph. The remaining `js-yaml` 4.3.0 and
unpatched `decompress` findings are explicitly time-bounded to trusted build
inputs in isolated compiler tooling; they do not ship in generated runtime
images. The audit gate records those narrow dispositions and will fail on any
unreviewed expansion while the upstream dependency upgrades are pursued.

## v0.6.0

v0.6 adds native relational models and the reactive application layer. A Drizzle table remains the single relational schema and relationship authority while Applik8s derives ArkType select, insert, and update contracts and attaches a provider-neutral model facet. The same table continues to work in ordinary Drizzle expressions; applications do not maintain a second field map.

Trusted context is declared once and carried through query, stream, and projection boundaries. The PostgreSQL provider lowers that contract to row-level security, transaction-scoped admitted settings, generated migrations, advisory locking, migration history, and pooled-connection cleanup. Queries are bounded authoritative snapshots with opaque resumable invalidation rather than inferred row diffs.

The release adds durable application streams, authorization-aware subscriptions, ClickHouse projections with idempotent writes and durable checkpoints, a framework-neutral browser store, React bindings, and a TanStack Start adapter. Generated gateways enforce authentication, query budgets, cursor integrity, subscription limits, replay bounds, and fail-closed model dependency declarations. Generated projection workers have bounded concurrency, restart-resume behavior, readiness, and explicit network access to application-owned ClickHouse installations.

The application graph now records native model, database, query, stream, subscription, projection, gateway, migration, and provider relationships as inspectable contracts. The compiler emits TypeKro resources for CNPG, migrations, gateways, ClickHouse, projection workers, Services, RBAC, and NetworkPolicy, and retries server-side apply while a same-named object is still terminating. Projection-store materialization and reactive compiler lowering are separated into focused modules with enforced dependency directions and line budgets.

The coordinated `0.6.0` package train includes `@applik8s/client`, `@applik8s/react`, and `@applik8s/tanstack-start`. Clean packed-consumer checks import every public entrypoint and build v0.4, v0.5, and v0.6 applications without workspace aliases. Runtime JSON Schema validation now enforces string patterns consistently with generated Kubernetes schemas.

Generated query gateways can be passed directly to `app.expose(...)`; the gateway binding carries its generated Service name, namespace, and configured port so applications do not repeat compiler naming conventions. The GuestBook flagship makes its complete responsive UI and local/public deployment profiles visible in the rendered page. Its public profile demonstrates Ingress, namespaced cert-manager `Certificate`, ExternalDNS intent, and an HTTPS application-graph URL while remaining precise that platform-owned controllers, issuance, and DNS propagation are separate evidence.

The clean production-dependency audit passes its reviewed expiring baseline but is not vulnerability-free: the latest TypeKro and ComponentizeJS releases still contribute seven upstream build-tool advisories, propagated by npm to twelve package findings. Generated runtime images do not contain that compiler dependency tree; the release fails on any unreviewed, changed, stale, or expired advisory.

Live OrbStack evidence proves generated TypeKro apply, PostgreSQL RLS isolation, migration execution, gateway and projection readiness, SSE invalidation, stream replay, ClickHouse projection/checkpoint state, projection restart/resume, and TypeKro-owned application deletion. KRO 0.9 can leave completed ownerless Job Pods and an empty generated CRD finalizer during deletion; the disposable-cluster harness records and narrowly recovers those cases only after `factory.deleteInstance()` succeeds. This is an explicit dependency boundary, not a claim of native KRO lifecycle behavior.

v0.6 does not claim distributed transactions, global exactly-once processing, automatic CDC for writes outside the observable transaction boundary, arbitrary analytical query planning, or production capacity from synthetic benchmarks. A second Kubernetes API server remains outside this release's evidence boundary.

## v0.5.0

v0.5 adds inert typed tasks and workflows, app-bound runtime handles, and a versioned `WorkflowEngine` provider contract. The first implementation pins Hatchet and its chart, runs it in PostgreSQL-only mode on external CNPG, disables RabbitMQ, and generates self-contained Node workers with health, graceful drain, retries, schedules, durable sleeps, child calls, event waits, cancellation, correlation propagation, fixed scaling, and optional KEDA task-stat scaling.

Durable orchestration is deliberately effect-free: external work belongs in retry-safe tasks, and canonical state still commits through v0.4 model transactions. Compiler analysis follows captured module-scope helpers and rejects hidden network, database, Kubernetes, filesystem, wall-clock, randomness, and ambient-timer access from workflows.

The longitudinal Tenant Platform adds onboarding and decommissioning workflows with compensation and explicit intervention. A fresh OrbStack Hatchet/CNPG proof exercises retry, idempotency, worker replacement during a durable wait, signal/resume, metadata propagation, compensation failure, cancellation, and TypeKro-first teardown.

v0.5 also introduces bounded connection-scoped Kubernetes execution for operators that coordinate a separately authorized cluster. Portable bundles declare named permission and endpoint-policy requirements; installation artifacts bind those aliases to namespace-local kubeconfig Secrets without exposing credentials to WASM. Remote reads are typed and paginated, remote mutations require owner-bound managed identity or UID/resourceVersion evidence, and the host pins one credential revision per invocation. Connection permissions never become management-cluster RBAC, remote owner references and cross-cluster atomicity remain unsupported, and a v1 mutation plan may address only one remote connection.

Operator-runtime DNS publication is now a first-class handler-safe primitive. The dedicated
`@applik8s/applik8s/dns` entrypoint normalizes and digests A, AAAA, and CNAME intent, exposes a canonical
typed ExternalDNS `DNSEndpoint`, validates explicit installation capabilities, and returns pure
create/guarded-update/guarded-delete/observation decisions. Stable publication identity survives record
changes; complete ownership metadata and durable UID evidence prevent accidental adoption or deletion.
Exact metadata-mapped secondary watches reconcile one local owner without namespace fan-out, while
connection-scoped publication uses bounded polling. ExternalDNS generation observation is deliberately
not reported as provider success or DNS propagation.

The Tenant Platform v0.5 artifact now uses that same local adapter to publish and revise tenant DNS with stable identity, exact owner wakeup, and guarded finalization. The pre-v0.6 maintainability pass also separates generated HTTP bundle construction, exposure normalization, graph serialization, compatibility policy, and deterministic TypeKro emission planning; ratcheted module ceilings and dependency-direction checks keep those boundaries enforceable. External provider packages can run the new registration-conformance harness before adding provider-specific semantic and live suites.

The final operator-runtime hardening preserves source-module identity while statically capturing thin
entrypoints and imported operator factories. Reachable declarations execute in isolated module scopes,
including same-named helpers imported through different aliases; unresolved lexical state and capture
cycles still fail closed. Nested status fields retain their names through ComponentizeJS, WIT, and
Wasmtime, declared finalizers are attached and removed by the host, and focused handler-safe imports
remain the supported minimal-WASM path.

Two-replica operators now keep healthy followers Pod-ready, cooperatively yield CPU-bound WASM work so
Lease renewal and health tasks continue, handle Kubernetes `SIGTERM`, release leadership during rolling
replacement, and retain Lease-expiry failover for forced crashes. OrbStack evidence covers two distinct
connection aliases with separate credentials and management identities against one API server. A
genuinely separate second Kubernetes API server remains an explicit post-v0.5 portability proof rather
than a release claim.

## v0.4.3

v0.4.3 is the final v0.4 correctness and release-discipline release. It closes the remaining gap between the durable-behavior implementation and its executable public contract without broadening into v0.5 workflow orchestration.

Transactional command callbacks now have two independent enforcement layers. The compiler applies a closed structural allowlist that rejects ambient I/O, wall-clock and random globals, dynamic code, and routes to the Node global object. The runtime separately installs an async-context membrane over `fetch`, browser network constructors, and Node process escape hatches while a model transaction is open. The serialized ApplicationGraph records both mechanisms and requires external effects to leave the transaction through declared outboxes or future durable tasks.

The release also makes the v0.4 command, event, handler, processor, Certificate, and DnsPublication surfaces consistently stable; adds a versioned executable scorecard over the longitudinal Tenant Platform graph; adds a clean npm first-run path; and enforces warning-free Rust formatting and Clippy gates across all targets. The scorecard's `10/10` values represent complete evidence coverage for declared v0.4 criteria, not a claim of perfect product maturity.

Release publication is now gated by a successful, unexpired live prerelease attestation for the exact commit being tagged. The OrbStack Tenant Platform and Kubernetes-WASM suites pass with TypeKro-owned installation deletion, bounded namespace cleanup, and no manual deletion of KRO-owned resources.

## v0.4.2

v0.4.2 closes the operator-image distribution gap in v0.4.1. The release publishes the Rust operator host to public GHCR for `linux/amd64` and `linux/arm64`, pins the compiler default to an immutable tagged manifest digest, and verifies a clean npm consumer can compile and build an operator from the public host before the GitHub release is created.

Generated operators now run as uid/gid `65532` with `RuntimeDefault` seccomp, a read-only root filesystem, dropped capabilities, disabled privilege escalation, and a bounded writable `/tmp`. The v0.4.2 host build recipe pins its Rust and Debian bases and selects the same non-root identity when run directly. Local source-tree tests and generated `apply.sh` retain an explicit base-image build-argument override without weakening the release default.

The release process also adds an expiring npm audit baseline over the complete candidate dependency graph. It distinguishes seven source advisories from npm's propagated parent-package count, documents the TypeKro and ComponentizeJS roots, fails on new or changed advisories, and treats the remaining build-tool findings as explicit remediation/containment work rather than runtime-image findings.

## v0.4.1

v0.4.1 is an optimization and capacity-hardening release. It preserves v0.4 command semantics while adding validated manual processor replicas/concurrency/resources/placement/disruption policy, multi-replica JetStream consumer lowering, bounded runtime scheduling modules, minified WASM handler bundles, and environment-tagged benchmark history for build size/time, cold start, memory, PostgreSQL contention, JetStream scaling, and capacity cost units.

Automatic lag-driven scaling remains deferred; PostgreSQL remains the serialization authority across all replicas.

Framework hardening in this bugfix also fixes the packed CLI executable and direct ArkType runtime dependencies; adds the WASM-safe `@applik8s/applik8s/operator` entrypoint; replaces authored-schema/entrypoint runtime loading with normalized metadata and statically extracted handler dependencies across local modules and ordinary operator factories; makes declared finalizers operational; adds fail-closed bounded secondary watches with generated RBAC; proves positive paginated Kubernetes list reads; and atomically replaces generated Kubernetes output.

## v0.4.0

v0.4.0 is the durable application-behavior release. It adds versioned command and event contracts, keyed PostgreSQL model transactions, inferred command processors, NATS JetStream transport, and ordinary Kubernetes SDK execution inside WASM closures without changing the v0.3 reconciliation substrate.

### Supported Path

- Define inert, schema-checked `command()` and `event()` contracts and bind model behavior through `Model.on.command()`.
- Declare command identity, target key, ordering, idempotency, expected revision, missing-target policy, transaction participants, history, emitted facts, and follow-up commands.
- Commit model state, transitions, history, durable results, and event/command outboxes atomically in PostgreSQL.
- Recover duplicate delivery from durable results without invoking the handler again; retain stable command, correlation, causation, target, result-revision, and model-revision identities.
- Generate self-contained Node processors, NACK Consumers, JetStream Streams, Deployments, NetworkPolicies, source maps, retention cleanup, lag observations, retry/dead-letter behavior, heartbeat probes, and graceful drain lifecycle.
- Run generated processors on a digest-pinned multi-architecture Node runtime by default (with an explicit image override), as non-root, read-only workloads with no service-account token, dropped capabilities, bounded resources, restricted ingress/egress, and fail-closed token or username/password Secret bindings.
- Use released TypeKro 0.26 NATS/NACK/JetStream infrastructure in direct and KRO modes, with application-owned Stream/Consumer/processor lifecycle.
- Import tree-shakeable `@kubernetes/client-node` Core, Apps, and Custom Objects clients inside WASM handlers through the host-owned Kubernetes credential and trust boundary.
- Use provider-neutral HTTP exposure intents with local Ingress or explicit cert-manager and external-dns bindings for managed public HTTPS.

### Flagship Proof

The v0.4 Tenant Platform slice proves command submission, keyed serialization, duplicate-result replay, concurrent delivery, atomic history/outbox visibility, broker relay, graceful processor restart, abrupt crash/redelivery, backlog recovery, consumer/database lag observations, Kubernetes SDK reconciliation, and clean TypeKro deletion against OrbStack.

### Maturity Boundary

PostgreSQL is canonical application state; JetStream remains at-least-once transport. v0.4 does not claim cross-database transactions, universal exactly-once processing, public replay/subscription APIs, analytical projections, automatic KEDA scaling, or durable workflow orchestration. Tasks and workflows are v0.5; public streams, projections, authenticated subscriptions, and reactive UI delivery are v0.6.

### Evidence

The release evidence is tracked in `docs/release-evidence-v0.4.md`. The complete release gate is:

```sh
bun run check:v04:prerelease:orbstack
```

## v0.3.0

v0.3.0 is the infrastructure-from-code substrate-freeze release. It turns the v0.2 TypeKro application proof into stable framework contracts for schema-first entities, storage-backed models, generated jobs, provider boundaries, durable status, operation targets, watch scopes, and generated runtime bundles.

### Supported Path

- Define reusable schema-first entities and materialize them inside `app(...)` as CRDs or Postgres-backed models with explicit backend semantics.
- Use bounded Kubernetes-native defaults for every app-scoped provider interface, with `app.defaults(...)` and `app.provide(...)` available for overrides.
- Use the Postgres `TransactionalDatabase` slice with CNPG-generated infrastructure, migration Jobs, generated runtime clients, duplicate-key behavior, and migration drift preflight diagnostics.
- Define generated `app.job(...)` and `app.schedule(...)` tasks with a durable runtime-created status ConfigMap, bounded history, conflict diagnostics, and authoritative KRO-owned app-status projection.
- Use stable operation-target contracts for TypeKro apply/delete and artifact-backed dry-run planning.
- Use stable TypeKro watch-scope contracts for exact objects, finite sets, label selectors, field selectors, and mixed resource groups; unsupported predicates fail closed.
- Consume TypeKro 0.25 through the published package, including first-class Valkey operator and Rook/Ceph object-storage factory re-exports.
- Generate deterministic server bundles with source maps, route manifests, runtime bundle manifests, health checks, route/action diagnostics, and no startup package installation.
- Declare generated versus external Secret object ownership without claiming externally populated Secret data.
- Validate packed packages through a clean consumer import smoke test, and exercise imported async `Proxy` plus `fetch` closure bundling through the Rust runtime bridge.

### Flagship Proof

`examples/tenant-platform.ts` is the v0.3 pressure test. It proves:

- TypeKro/CNPG/Postgres infrastructure for a Tenant Platform control plane.
- Postgres-backed `Account` model create/query behavior through the generated admin API.
- generated migration preflight/retry behavior and drift fail-closed diagnostics.
- authoritative KRO-projected generated-job application status and retained migration completion history in the durable runtime store.
- generated repair Job, cleanup CronJob, admin server, status reconciler, RBAC, runtime modules, and diagnostics as inspectable TypeKro/Kubernetes artifacts.

### Maturity Boundary

v0.3 ships one bounded Kubernetes-native default for every native provider interface: Postgres/CNPG models, Valkey indexes, Kubernetes-resource counters and watches, Kubernetes Secret material and credentials, bounded ConfigMap queue/object storage, and Ingress exposure. Users do not need `app.provide(...)` for the golden path. TypeKro 0.25's operator-backed Valkey and Rook/Ceph surfaces are available for explicit production-scale infrastructure, where their cluster lifecycle prerequisites remain visible. KRO owns the root application status projection, while the runtime-created status ConfigMap remains the durable concurrency/history store. Runtime supply-chain posture is metadata-only: generated artifacts declare unsigned/no-SBOM/no-provenance status rather than claiming verification.

Not included:

- broad external provider catalogs beyond the concrete and explicitly re-exported infrastructure slices
- generic workflow orchestration beyond Kubernetes-native generated jobs and durable phase/status primitives
- full Helm, Kustomize, OLM, OCI, SLSA, SBOM, or admission-policy enforcement
- workload-movement or disaster-recovery product guarantees

### Evidence

The release evidence is tracked in `docs/release-evidence-v0.3.md`. The required gate for the current release candidate is:

```sh
bun run check:v03:prerelease:orbstack
```

## v0.2.0

v0.2.0 is the TypeKro-native Kubernetes application release. It keeps the v0.1 operator/runtime contract and adds the integrated app-composition proof centered on `examples/guestbook.ts`.

### Supported Path

- Install one user-facing package, `@applik8s/applik8s`, for SDK authoring, TypeKro integration, app DSL helpers, and selected TypeKro factory re-exports.
- Build wrapped TypeKro compositions with direct callable operator installs, e.g. `const install = guestBookRenderer({ namespace, replicas })` inside `sdk.kubernetesComposition(...)`.
- Instantiate generated CRD factories from the returned install binding and compose their status through TypeKro-visible expressions.
- Attach TypeKro-backed listeners to resource instances and scoped resource groups without hidden global registration.
- Generate composition-scoped app servers, Services, ServiceAccounts, RBAC, route bundles, source maps, route manifests, and route failure diagnostics from `app.server(...)`.
- Use typed resource actions in generated app servers: `create`, `get`, `query`, `patch`, `delete`, and buffered `increment`.
- Declare cache-backed indexes and aggregates so request paths avoid unbounded Kubernetes list-all behavior.
- Use first-class permission bundles and inferred RBAC while unsupported dynamic resource access fails closed.

### Flagship Proof

`examples/guestbook.ts` is the v0.2 pressure test. It proves:

- `GuestBook`, `GuestBookEntry`, and `GuestBookPageViewBucket` CRDs generated from typed schemas.
- direct callable TypeKro operator install through the wrapped application composition.
- generated web server and cached Valkey-backed `publishedGuestBookEntries` index.
- moderated `GuestBookEntry` reconciliation with typed live reads.
- buffered page-view counters through `GuestBookPageViewBucket.increment(...)` instead of per-request Kubernetes writes.
- aggregate workers that project entry counts and page-view totals into `GuestBook.status`.
- generated route diagnostics through route IDs, source locations, route manifests, bundle inputs, structured failure logs, and route IDs in failure responses.
- live local-cluster validation through the GuestBook e2e suite and full prerelease gate.

### Maturity Boundary

v0.2 is intentionally Kubernetes-native. CRDs are appropriate for control-plane resources and low/moderate Kubernetes-native domain state. applik8s does not claim CRDs are a general-purpose application database.

Not included:

- storage-backed `app.model(...)` semantics, migrations, or database constraints
- production-grade generated web framework behavior beyond the documented generated app-server path
- ingress/gateway/TLS exposure primitives
- arbitrary JavaScript predicate lowering beyond Kubernetes-lowerable selectors and generated-label semantics
- ambient untyped Kubernetes clients or direct in-handler Kubernetes writes outside operation plans
- workload-movement or disaster-recovery product guarantees

### Evidence

The release evidence is tracked in `docs/release-evidence-v0.2.md`. Before announcing v0.2, the required gate is:

```sh
APPLIK8S_RELEASE_LIVE_E2E=1 APPLIK8S_E2E_CONTEXT=orbstack bun run check:prerelease
```

## v0.1.0

v0.1.0 is the first public evaluation release of `applik8s`.

### Supported Path

- Define typed CRDs and proxy-first operator handlers in TypeScript.
- Test handlers locally without mutating a cluster.
- Compile handlers and reachable TypeScript code into a WASM component artifact.
- Generate Kubernetes CRDs, RBAC, ServiceAccount, Deployment, runtime manifest, Dockerfile, source maps, and apply script.
- Run generated handlers through the Rust operator host.
- Use runtime-authored `Ready` conditions, structured logs, source-mapped diagnostics, and replay artifact inspection.
- Install operators through plain Kubernetes YAML or TypeKro composition.

### Maturity Boundary

v0.1.0 is correctness-first and intentionally conservative. Unsupported features fail closed.

Not included:

- multi-version CRDs and conversion webhooks
- arbitrary external capability kinds
- full production HA and rollout/rollback guarantees
- Helm/Kustomize/OLM/OCI distribution
- signed provenance/SBOM enforcement
- production-grade multi-cluster or disaster-recovery automation

### Breaking Change Policy

Before `v1.0`, TypeScript authoring APIs and generated manifests may change. Runtime/handler compatibility is guarded by explicit manifest, ABI, and runtime requirement checks; unsupported combinations fail closed.

### Primary Docs

- `README.md`
- `BACKLOG.md`
- `RECONCILIATION_CONTRACT.md`
- `docs/first-run.md`
- `docs/imagejob-golden-path.md`
- `docs/typekro-golden-path.md`
- `docs/generated-artifacts.md`
- `docs/runtime-diagnostics.md`
- `docs/api-reference.md`
- `docs/troubleshooting.md`
- `docs/release-gates.md`
- `docs/runtime-image.md`
- `docs/scale-boundaries.md`
- `docs/kubernetes-compatibility.md`
- `docs/positioning.md`
- `docs/future-surface.md`
- `docs/decisions.md`
- `docs/maintainer-policy.md`
- `docs/security-model.md`
- `docs/contract-evolution.md`
- `docs/stabilization-boundary.md`

### Admitted relational snapshot reentrancy

Same-database helpers can reuse an active read-only snapshot and its retained
change sequence without opening a second lock-conflicting transaction. Different
context/database/authority nesting and observable writes fail closed. See
[the contract](docs/relational-snapshot-reentrancy.md). Source qualification and
package-consumer adoption must be recorded separately.

Local schedule-control wiring: compiled stream processors with declared application schedule
bindings receive the exact local control endpoint and depend on that process. Missing
control artifacts fail plan validation; unrelated workers receive no schedule endpoint.
Owner-local plan regressions cover declaration order and missing control. Integrated
schedule mutation and single-owner recovery remain unqualified.

Local EventLog projection: selected managed NATS endpoint bindings override cluster
runtime projections for provider kind, servers, stream and subject prefix. This
prevents escaped cluster JSON from reaching local workers; unrelated provider
settings remain intact. Planner regression checks valid JSON and exact endpoint
ownership. Actual worker startup/event round trips remain integrated qualification.

Local supervisor recovery retains its five-attempt budget across immediate post-
readiness crashes, with exponential backoff. A runtime must remain healthy for
60 seconds before automatic recovery receives a fresh budget; explicit reload
and changed-plan reconciliation reset the affected resource budget. Exit time
is captured before queued recovery work so queue delays cannot imply health.

Managed local scheduling: the supervisor supplies the canonical schedule-control
endpoint to its web host. Vite serve omits embedded schedule execution when that
endpoint is present, preventing a second lease owner; standalone Vite retains
its local scheduler and production web builds remain free of schedule execution.
Actual controlled-schedule mutation/restart qualification remains open.

Native GET host routing forwards the original request/path/input to its existing
query gateway using the declared runtime endpoint. TanStack Start uses Nitro
middleware restricted to the generated exact read-path set; unrelated application
paths continue normally. Reserved identity/health paths cannot be read aliases.
Actual packaged service/browser and identity qualification remain open.

HTTP runtime operations expose the native React mutation hook. Its idempotencyKey
option is evaluated per input and sent as the exact request header, overriding
configured defaults without sharing state between calls. Explicit invalid keys
fail before dispatch. Command-only revision/command-ID options are rejected for
runtime hooks. Acknowledgement and transport failure both leave durableResult
unknown; only application-specific retained observation can qualify completion.
Client regressions and a rendered-hook loopback test cover identity/retry routing;
full browser lifecycle and separately deployed workflow recovery remain open.

Code-agent run/cancel declarations preserve the runtime mutation-hook interface.
The controlled workspace regression checks both hooks and the existing fenced run.

Ory issuer validation now accepts HTTP only on localhost,127.0.0.1 or IPv6
loopback and otherwise requires HTTPS. Credentials, query and fragment in issuer
identities are rejected. The local provider qualification script reuses the
maintained browser-login helper and adapter, creates two real password sessions,
and checks anonymous/forged denial, restart retention and selective revocation
using an owned digest-pinned Kratos container and volume with cleanup.

Kratos application-role admission uses administrative metadata_public only.
Self-service identity traits never grant roles, even when named role or roles.
Existing deployments storing authorization in traits must move it to controlled
metadata or canonical application grants before privileged access is restored.

Local managed NATS lifecycle creates its declared file-backed JetStream stream
before publishing provider readiness. Existing streams must match subject, storage,
retention and replica semantics; incompatible state is rejected without mutation.
Official NATS clients are reused; application publishers remain verify-only.
Planner endpoint-ownership and supervisor startup-gating regressions accompany an
opt-in real NATS lifecycle fixture (packages/cli/test/fixtures/local-jetstream-qualification.ts).

Local workflow provider projection correction (2026-09-06): the local compiler
replaces target-specific Hatchet API/engine/TLS/token projections with the exact
allocated loopback endpoints and brokered worker credential. Unrelated provider
settings remain intact. The 31-case local planner suite and filtered deployment
compiler typecheck pass. Actual downstream startup exposed this defect; the
repaired cohort still requires packaged service/recovery qualification.

Local durable event-consumer lifecycle (2026-09-06): compiler artifacts now carry
exact EventLog owner, durable name, contract filter suffixes and acknowledgement/
retry policy for command processors and lakehouse publishers. Local planning
resolves processor capacity from the selected graph and provider prefix from its
local binding. Provider startup verifies retained pull consumers, creates missing
ones through official NATS clients, and fails on incompatible policies without
resetting acknowledgements. Runtime publishers/consumers do not provision broker
infrastructure. The owned real NATS fixture verifies acknowledgement retention
across restart and no redelivery of acknowledged messages. Compiler/reader/planner
regressions protect the declaration handoff; full packaged application acceptance
remains separate and open. External broker lifecycle is not qualified by this test.

Managed local NATS startup bounds initial protocol connection retries to30s,
retrying connection/timeout failures after Docker TCP publication. Authentication
and incompatible retained policy failures remain immediate. The real fixture
starts initialization before its owned broker and verifies recovery, durable
consumer acknowledgement retention, restart and cleanup.

Local startup and source rebuilds can consume a compiler-declared
applicationHost.localRuntime executable. The CLI checks its build-root path and
byte digest before handing its Node command to the existing single host process.
Without this artifact, existing web dev commands remain selected. Reader tests
cover mutation, path escape and absence; generated host/runtime acceptance remains
open until the compiler host emitter is adopted and exercised.

Generated function-native workflow edits now derive missing relational change
scopes even when they inherit an existing trusted context. They preserve the
original context digest and precomputed scopes. This repairs nested model writes
that otherwise fail with applik8s-command-change-scopes-missing after an admitted
workflow handoff. Emitted-worker regression covers inherited, precomputed and
principal-only contexts; installed recovery qualification remains separate.

HTTP factory callbacks now snapshot referenced JSON-valued enclosing parameters
inside their own lexical scope while preserving module-helper dependencies and
same-named module bindings. Unused parameters are not serialized. HTTP policy
callbacks reject unresolved dependencies during compilation. Generic factory,
shadowing and emitted-authorizer regressions protect this boundary; actual
deployed lifecycle/authority qualification remains separate. See
docs/http-factory-callbacks.md.

Generated callbacks now retain immutable sibling helpers declared inside a named
installation factory. When a helper reaches one statically selected member of an
immutable factory result, dependency emission includes only that member and its
explicit constructor bindings. Dynamic, ambiguous, mutable, or unresolved lexical
state and any executable `this` receiver remain a compile-time rejection. The
specialized result retains its authored `Object.freeze` boundary. The full Billing
lifecycle graph now emits its payment-subscription projection without dropping
customer, subscription, or exact replacement writes.

Profile-only providers now share semantic capability IDs with their consumers. Default and qualified AI bindings reach emitted agent configuration without ambient assembly selection; existing authored IDs are preserved. Retained deployments still require explicit migration qualification.

Relational models can now declare a field/value predicate for rows intentionally
visible across access contexts. The metadata survives schema registration,
promotion and the serialized runtime graph. Direct transactions and generated
CRUD route matching pre/post transitions to both scoped and sanitized shared
invalidations, preserve private-only routing, and use one context-before-shared
commit-lock order before row mutation. Because direct handlers may issue raw Drizzle
writes, access-controlled databases reserve shared delivery conservatively before
every direct handler. The source suite includes unit and real PostgreSQL two-principal
coverage; exact-package original-consumer adoption and retained application qualification are
tracked separately.

- C065: explicit query-only `.public({ anonymous: true })`, optional concrete Identity admission, and canonical anonymous snapshot receipts. Existing `.public()` remains authenticated; mutations, internal workload routes and anonymous subscriptions do not gain anonymous authority. Query callbacks accessing identity must narrow the anonymous variant. Anonymous admission and authorization require the current active catalog revision and compiled digest to match the live generated gateway. The generated-corridor regression round-trips the authored graph, executes emitted schemas, routes, callbacks and relational selection against an in-process PostgreSQL-compatible engine, and keeps mixed actor/relational execution isolated. This source evidence does not establish downstream public-data or deployed runtime qualification.
Target-free Agentic local assembly now accepts an explicit typed local Hatchet
WorkflowEngine implementation instead of silently reusing developer workflow
credentials. The named and unqualified local WorkflowEngine bindings share the
same application-owned implementation, preserving the exact worker token and
Secret provenance required by the compiler. Starter, developer, dedicated, and
external installation profiles are unchanged; product artifact consumption and
physical workflow lifecycle qualification remain separate gates.

The target-free WorkflowEngine compiler boundary now authenticates the selected
application assembly binding with private current-generation provenance and a
recomputed configuration digest. A distinct local token/Secret may be admitted
without matching inactive installation branches, while coincidence and stale
authority remain rejected across the shared workflow, schedule, managed-model,
and reactive consumers. Downstream packaging and physical lifecycle gates remain
open.

C1311 closes the remaining selected-assembly propagation gap: descendant graphs
retain the assembly authority kind, all four workflow credential callers require
the current-generation selected binding/profile/alias, and target-free scheduler
projections reject independent key/Secret drift. Missing or foreign aliases,
wrong Secrets, missing local WorkflowEngine providers, stale authority, and
inactive-branch coincidence remain fail-closed. This is source evidence only;
exact artifact consumption, product generation, and physical Hatchet lifecycle
qualification remain separate gates.

C1354: target-free local application emission now enforces the local source-map
policy at the shared TypeKro boundary for every generated application runtime.
Optional runtime maps and their manifest references are removed before retained
inventory accounting, while normal and other profiles preserve diagnostics. No
provider or physical lifecycle qualification is implied.

C1393: public local PostgreSQL test-session grants now require issuer-authenticated
current-session identity, deeply immutable connection fields, restricted
credential/lease/role authority, and fail-closed lifecycle checks. Domain-neutral
grant regressions are checked in; physical provider issuance and qualification
remain separate gates.

C1727: ML source adds a domain-neutral decision custody contract for atomic
reserve/observe/terminal retention and strict full-distribution validation. It
does not select a model, supply durable storage, authorize an application effect,
or establish a local/deployed/browser inference result.

# v0.9 E0 fresh-plan convergence (2026-09-23)

- Fresh Kubernetes plans can discover desired custom resources before their CRDs
  are served, while permission and other discovery failures still stop planning.
- The retained managed application-host binding declares the compiler-owned
  physical contribution used by the canonical plan.
- Generated Agentic Start manifests pin Effect's Node shared platform prerelease
  to the version used by the packaged Alchemy plan host.

- Compact OrbStack and external OCI registry constructors now retain typed
  implementation metadata for selected profile bindings. Cluster-specific
  publish/pull reachability remains a deployment prerequisite.

- Celld binding review corrections reuse the kubeconfig-aware CLI transport under one finite, cancelable observation; configured cluster namespaces retain exact selected-plan provenance. New packages retire the temporary internal provider-runtime alias in favor of the existing provider-extension runtime. Existing archives stay unchanged; see [binding and migration guide](docs/celld-provider-bindings.md).
# v0.9 local execution contract classification

- Marked the supported local-postgres execution boundary, two compiler-root
  API bridges and local-framework-schema preview with experimental stability.
  Source documentation and generated catalog now agree; unrelated compiler APIs
  retain their prior classification. This correction changes no runtime behavior,
  export maps, credential/claim authority or provider qualification scope.

- External AgenticStarter identity connections project all three explicit typed
  endpoint inputs into Kubernetes workloads and discard unselected default Ory
  installation coordinates. Missing or unsafe inputs remain refusals.

## Generated factory load cost — v0.9 candidate

The compiler instrumentation plugin now applies its existing generated-factory
exclusion before reading a file. Esbuild remains the source reader for those
already generated modules. Authored modules still receive byte-keyed callback
capture and changes invalidate that capture. A source-only I/O regression and
revert control prove the avoided reads; no original-application timing reduction
or shared bundle cache is claimed.

## Native Local Hatchet Scheduler — v0.9 candidate

The Agentic target-free Local assembly now explicitly selects Scheduler.hatchet
over its existing owned WorkflowEngine. Native admission and workload lowering
prove the exact scheduler dependency and add that engine's readiness and SDK
credential slots only to its scheduler consumer. The scheduler has no separate
resource graph or lease. Local generated clients require the existing Root-owned
endpoint, TLS and token slots; they do not fall back to cluster endpoints or
ambient credentials. Missing selected scheduler authority refuses before
expensive runtime bundling. Compatibility targets and Kubernetes keep their
existing projection. Source fixtures are not original service or restart proof.

## Native PostgreSQL explicit image diagnosis

Native PostgreSQL cohort refusals now name the failing
check=postgres-image-reference and implementation member, without printing the
image or credential values. The native authority keeps its explicit repository
and lowercase SHA256 pin requirement. Official images can use the supported
explicit form docker.io/library/postgres@sha256:…; unqualified shorthand names
refuse with that form in the diagnostic. No registry inference, normalization,
mutable fallback or retained-identity rewrite is added. Different explicit
spellings still cannot be merged into one aliased physical identity. Malformed
pins, whitespace and multiple @ separators refuse before operation writes.

Absent released-snapshot parents now refuse with SNAPSHOT_PARENT_ABSENT, distinct
from missing snapshots under private parents and incomplete sealed snapshots.
None of these observations grants fresh or retained migration authority.

The internal protected-file custody primitive is groundwork only. Its exact
metadata/descriptor/fence and nonblocking FIFO controls do not expose a public
native credential projection or claim an application lifetime with those inputs.

Retained fixed-capacity backing teardown now preserves its proven empty 0700
mount placeholder, so a retained Docker bind volume does not point at a removed
directory. Failed remount rollback preserves a preexisting retained placeholder;
fresh failed acquisition and explicit delete-policy cleanup retain exact removal.
Explicit retry after a detach failure reruns the complete currentness, signed
image and mounted identity checks instead of returning a cached rejection. It
adds no automatic retry, force detach or stopped-root/crash adoption authority.

Fresh host-port refusals now report the exact selected port and infrastructure
implementation, or application-workload-listener when only the placed workload
inventory identifies it. This does not infer a logical artifact owner, change
port allocation, stop foreign listeners or weaken the fresh absence requirement.

Diagnostic member identifiers are now bounded to 256 safe ASCII characters.
Malformed, control-bearing or oversized identifiers report (invalid) instead
of entering image or port diagnostic text. Image/port admission rules are
unchanged. Host-port diagnosis intentionally reports the first observed conflict,
not an exhaustive scan of every port.

Natural application-process exit now joins the original child's close event
and final currentness check even if its process group is already absent.
A stop promise cannot disclose retirement from group absence alone. This
does not issue a durable clean-retirement receipt or enable cold restart.

Native restricted PostgreSQL readiness failures retain the fixed refusal family
and now expose only the failed phase (query, row-count, role-policy or close),
the source-owned policy check name, an actual five-character SQLSTATE when
present, and whether connection cleanup also failed. Driver messages, queries,
rows, URLs and raw causes remain withheld. The role policy, 30-second startup
poll, restricted credentials and readiness authority are unchanged. These
diagnostics do not identify the cause of the original consumer's failure until
that consumer executes the probe.

An initial API application startup failure now joins destruction of its admitted
native prefix through the same Alchemy stack and original operation claim before
returning the primary error. Distinct cleanup failures remain aggregated; a
revoked fence prevents destruction. Declared retained volumes remain retained,
and the native effect-pending journal remains unknown. This adds no retry,
stopped-root adoption, durable clean-retirement receipt or post-close cleanup
route for allocations made by an older API process. Real PostgreSQL cleanup
qualification remains open; the current Docker API probe timed out before
fixture allocation.

## Native Local original pending-prefix retirement

The configured controller adds retirePartialApplication(): one original pending
PostgreSQL pair can be retired through its existing Alchemy state under a truly
released prior epoch. It proves the original daemon commitment and complete
created-ID/props/volume custody before exact-ID container disposal, retains data
and leaves API/native unknown records unchanged. Extra/uncertain rows, changed
selection, expired owners and incomplete historical identity refuse. Preparation
may be retried after release; an effect-pending physical attempt is never
automatically repeated. This is physical disposal, not fresh/Ready/stopped or
restart admission. See docs/native-local-failed-prefix-retirement.md.

The 0656 initial-start cleanup is corrected: destruction requires a fresh record
created in the current invocation and no preceding Alchemy state. Retained
readiness failures cannot destroy earlier resources. Created full IDs fence
cleanup mutations, including same-name replacement races. PostgreSQL 17 SQLSTATE
diagnostics now filter documented classes; transport EPIPE and unknown classes
are omitted. This is a class-shaped-code filter, not an exhaustive code registry.
Actual child close is joined without claiming a bounded whole-root close wait.

The fresh-start cleanup regression now executes the maintained native executor,
configured Alchemy root and actual Container/Volume providers over real SQLite.
Only external Docker/SQL effects are inert. It proves full-ID capture/targeting,
retained volume survival, copied-claim same-name replacement refusal, and actual
prior-inventory suppression. Four guard reversions fail their corresponding
real-path assertions. Retirement no longer sets the application's stop flag.
A new controller repeating completed disposal still refuses OUTCOME_UNKNOWN;
the original controller caches its completed action without another disposal.

- Generated workflow gateways encode their complete admitted input/output schema maps with the existing offline gzip representation, checked against exact uncompressed length and SHA-256 before parsing. Contract filtering and validation stay unchanged; schema maps decode once at process initialization.

- Managed Local fresh-resource refusals distinguish EventLog and ObjectStorage and name the selected implementation plus container/volume collision. The existing maintained `.identified(stableLowercaseName)` constructor selects a distinct implementation identity, and thus a new deterministic managed Docker tuple, without changing logical stream/bucket/engine configuration. Apply it to the actual implementation shared by every profile/dependency; keep the value stable throughout that deployment. This is a new deployment, not adoption, cleanup or a port-availability guarantee.

- Route closure scanners now use an escaped complete-identifier pattern around selected binding/factory/member names, including `$store[key]`, trailing-dollar and embedded-dollar identifiers. Computed access, including optional computed access, remains refused; unrelated identifier fragments are not treated as the selected binding. The earlier scanner-family statement was incomplete until this successor.
- This narrow successor leaves Hatchet collision diagnostics unchanged (`MANAGED_WORKFLOW_FOREIGN_RESOURCE_PRESENT`); naming those resources remains a follow-up. The previous diagnostic slice renamed S3's port refusal to `MANAGED_OBJECT_STORAGE_PORT_IN_USE`; EventLog retains `MANAGED_EVENT_LOG_PORT_IN_USE`.

- Remaining fixed-keyword safety-policy lookalikes (for example local `$Date`/`$this`) are not part of this narrow fix; it closes interpolated identifier matching and declaration/name recovery, not every JavaScript lexical shape.

- Generated HTTP, reactive and workflow bundling now preserves genuine public `defineApplicationProviderRuntime` constructor/validator provenance in reusable workspace and maintained packages even when ordinary package callback instrumentation is disabled. It uses the existing named-import recognizer and source transformer; unrelated package HTTP/workflow callbacks and helper graphs stay untouched. Arbitrary third-party packages under `node_modules` remain outside this instrumentation eligibility; this slice does not add a portable third-party callback contract.

- Hatchet fresh-resource collisions now name the selected implementation and exact database container, engine container, retained volume and/or network found. The refusal code and allocation/ownership policy remain unchanged, and no resource is mutated by this observation.

- Private-constructor eligibility uses genuine public non-type named imports within trusted workspace/maintained paths, not a consumer or reusable-package name. Workspace links resolved to real unminified `dist` files are eligible; copied third-party `node_modules` or already-minified dependency output without authored provenance is not covered.
- The type-only registrar guard also applies in the pre-existing maintained instrumentation mode.

### Pending startup dependency observations (unreleased)

Generated HTTP and agent health bodies name the current initialization dependency;
query gateways retain all concurrent pending dependency families, including
multiple waits on one family. The operation authority exposes a passive
`preparationPhase` getter for schema verification, catalog staging/activation,
predecessor/static authority and operational observations. It neither issues SQL
nor grants readiness. The parent recognizes `initializationError` and
`lastDependencyError` through the existing bounded private redaction route;
public failure metadata contains only fixed dependency families and phases.

Listeners, initialization order/concurrency, retries and readiness deadlines are
unchanged. An absent HTTP response still cannot distinguish module loading,
pre-listener private hydration or a blocked event loop. Catalog-stage observations
are not proof of a PostgreSQL lock wait; same-connection backend observations and
original application startup/restart evidence remain open.

### Pre-listener startup observations (unreleased)

Verified Node .mjs launches can report a closed set of source-owned phase names:
main module entered (after static imports), initial credential/configuration
reads, private constructor waits, search runtime construction, and the actual
server listening event. The existing per-launch correlated decoder consumes
phase packets on stdout separately from fatal stderr frames. No values, provider
names, paths, SQL, tokens or configuration are in a phase packet. Unknown
arguments are ignored; observer errors preserve return/rejection identity.

Startup failures retain parent-observed child-spawn, first stdout/stderr byte
and first primary HTTP response timestamps, plus the last phase and its age.
The separately named reportedListenerAtUnixMs is a child observation: it cannot
prove an open port or grant readiness. An actual primary HTTP response is tracked
separately. The internal hook/token is not a security boundary. No module-entered
packet leaves static import/evaluation and earlier preload execution unresolved.
Only initial hydration assembly calls are wrapped; rotation watchers do not
replace startup observations. Runtime flags, environment, source integrity,
readiness/fences, initialization ordering, retry and deadline policies stay intact.
No PostgreSQL wait/backend, original Ready or restart admission is claimed.

Silent-child startup failures now retain a parent-observed fallback phase and
explicit computed readiness-loop start/deadline/elapsed metadata. Validated child phases retain
precedence. The enforced readiness budget is unchanged; process count does not
scale it and a timeout does not identify its root cause.

Startup diagnostics now pair the retained HTTP status with its exact check
ordinal, primary/additional classification and bearer-use flag. The latest
attempt is recorded separately: an earlier additional-check 401 cannot be
misattributed to a later primary check with no response. URLs use the existing
bounded private redaction route and non-enumerable descriptors; headers and
credentials are never copied. Readiness, bearer resolution and currentness
fences are unchanged.

The diagnostics successor completes missing module/listening markers across the
maintained generated runtime families and host/server entrypoints, suppresses
empty phase log entries, and records the field/vocabulary contract in
`docs/application-process-startup-observations.v1.json`. PG handle assembly has
its own `postgres-binding-*` labels. A captured web entrypoint gets module entry;
its private listener implementation is not inferred. SQL waits, import cost and
starvation remain unproven; the last child phase grants no authority.

Catalog-stage health observations now name the source-owned awaited frontier
(connection acquisition, advisory lock, catalog reads/write or commit), with
its start time. Observation callback failures cannot change SQL execution or
primary failures. Query order, transactions, locks, retries, pool sizes and
readiness deadlines are unchanged; no new metadata SQL query is introduced.

Native SignalStore follow-up: compiler-authored declared connection metadata scopes the reserved alias to signal-using workflows. Signal-free multi-database workflows/hosts retain admission; other streams no longer drive selection. Missing or conflicting declared authority still refuses. No grant, ambient URI or stopped-root recovery path is added. The neutral two-database and metadata-transport controls are prepared; qualification is queued behind the original replay heavy-host claim.

Native Local unresolved AI/StructuredGeneration workflow selector wrappers now refuse before runtime source emission with LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED. This applies only to reached capability contracts; concrete selected configurations and non-Local selection generation remain unchanged. No selector/key/endpoint value is projected by inference. Neutral source-boundary assertions are prepared; heavyweight qualification is pending.

Workflow bundling successor prepares at most two same-generation workers per fresh nonsplitting esbuild program, preserving standalone hashes, per-entry full input metadata and provider ownership order. This bounds batching without reusing authority proofs across generations. Collision/mixed-generation/shared-output cases refuse. Real framework qualification, memory and original compile savings remain pending; the tiny metadata probe passed.

Native workflow actor calls use the existing canonical endpoint contract for their validated ApplicationHost receiver. Endpoint metadata is emitted per reached actor effect; absent native host production still refuses, with no fixed-alias URL fallback. Non-Local endpoint projection remains unchanged. Source preparation only; real graph, authority and cycle qualification remain queued.

## Native Local protected SecretRef inputs — candidate

The native API host can capture an existing private credential file and pass its nominal source through `protectedCredentialSources`. Exact selected namespace/Secret/key/alias, source custody and per-artifact emitted membership are required. No credential enters child environment, configuration or public plans; the owning Root performs currentness-fenced reads for private redaction, and the generated private constructor performs descriptor-validated hydration. Missing, forged, unused or changed inputs refuse. Kubernetes Secret mounts and selected database authority are unchanged. See docs/native-private-credential-projection.md. This candidate needs frozen qualification/review before owner release; no original consumer startup is claimed.

### Native protected-source qualification scope

The public-only neutral qualified accessToken/config/default/primary-DB fixture
compiles through the actual API issuer. The credential/config/custody/selection
suite passes; generated hydration executes the captured constructor/validator
against real owned files, and the real Alchemy process suite proves the private
redactor is ready before any child spawn. Six source reversions fail causally
and restore exact bytes. These are inert SQL/Docker seams and neutral local
processes, not original consumer startup, real endpoint/token/grants or cold-root
adoption. Existing captured web bytes without a credential hydration footprint
remain refused. Rotation needs newly captured custody and admission; it is not
an automatic filesystem edit within a fixed controller source set.

A public structural original-host observation now confirms the older readyz
body is ready plus dependencies[]. A neutral18-entry/one-pending/index16
regression preserves name/ready/index/count, drops error text and asserts absent
identity/status/age are not fabricated. It establishes parser-shape compatibility,
not why the pending original dependency failed or original application Ready.

The 2026-10-10 supervisor/observability RFP and host-policy decision amendments
are normative. Required-slot manifest, off-loop compilation, shared policy/schema
and diagnostic-tier work are explicitly successors, not features of this slice.
The generated diagnostic inventory is still compatibility-classified by the
existing generator; tier auditing must preserve/remediate published candidates.

## Native Local credential log normalization — candidate

Root-private redaction now covers raw, BOM-stripped, trimmed and nonempty per-line credential forms before child spawn, including split stdout/stderr chunks. Credential hydration bytes, selected authority and environment projection are unchanged. The neutral regression uses the real protected-file reader, issued workload contract, Alchemy process provider and generated reader in an actual Node child; SQL, Docker and operational lease storage are not exercised. Redaction remains exact-form protection, with Root-lifetime memory retention and no guarantee for arbitrary encodings or remote transformations. This successor requires frozen qualification and review before the first live token.

## Compile-scoped callback preparation reuse — candidate

Workload bundles in one compiler invocation can share a verified private-callback replay module. Every hit rechecks the current graph grant and hashes selected callback source bytes; a new compiler invocation owns a fresh cache. Imported constructor provenance probes, including failed probes, remain uncached because they can consult additional re-export files. The cache bounds entry count and total UTF-8 payload using the existing host preparation policy; this is a pure syntax cache, never an admission or credential grant. Neutral evidence covers one versus 35 lookups, two real esbuild builds sharing a scope, a fresh-scope build, graph mutation and callback/barrel source changes. This does not establish an improvement to an original application compile.

## Native credential whitespace redaction — candidate

Whitespace-only derived forms no longer redact ordinary log spaces and tabs. Entirely blank credential files refuse before process spawn with the existing private-credential-empty diagnostic; nonblank short values remain protected and hydration bytes are unchanged. A neutral real-child regression checks blank lines plus preserved log layout and zero spawns for a blank credential.

## Imported Local web host private scalar delivery — candidate

A captured web ApplicationHost declares its environment-reading protocol in compiler artifact metadata. Native lowering projects only its reached, exact selected non-secret scalar configuration proofs into sensitive child environment slots; unsupported roles and conflicting references refuse before startup. Standalone native hosts retain private-file hydration. Metadata-only reconstruction does not register new native configuration files for captured bytes. SecretRef credentials retain their protected-file/emission-membership route and cannot use this scalar protocol. Raw and hydrated scalar forms remain redacted. No arbitrary captured-code conformance or original consumer Ready is claimed.

### Native same-lifetime recovery contract and keeper shutdown

Same-lifetime recovery is implemented through the native one-second-after-completion monitor and complete admitted-root reconciliation, with no exponential backoff or whole-recovery wall-clock guarantee. Public status is last committed state; it reports blocked/updating without endpoints during reconciliation, then Ready only after a fresh successful CAS. Test-only extensions qualify that transition and terminal unknown-error behavior using real children. Original captured web recovery remains open; see the supervisor RFP recovery contract.

The claim keeper explicitly exits its own Worker thread after pending renewal joins, SQLite closes and its stop reply is sent. This fixes Bun closed-parentPort workers remaining alive; the parent still requires acknowledgement and exit 0 and joins termination before releasing the claim. Real source-Worker Node and Bun cases and modeled parent shutdown cases retain the current claim until the original parent releases it. The canonical c090a044 build passed the real emitted production parent/Worker stop tests on Node and Bun, and the Bun revert control failed as expected before byte-exact restoration and the second passing run. No TTL or custody policy changes.

Native Local function-native schedule callers now declare the actual schedule-control receiver using the existing canonical endpoint slot. The caller appends the framework management path; the Root projects the issued loopback origin and shared internal-operation authority. Missing receivers refuse before process declaration. Kubernetes/AWS retain their existing declared management URL; no ambient fallback is added.

A portable required-native-environment manifest pairs selected emitted readers with their registered slot names. The bundle reader validates it; native workload issuance refuses an undelivered registered name with workload and variable before start. Initial registration covers schedule-caller endpoint and internal authority. Coverage is explicitly compiler-registered readers: this is not complete coverage of other emitters, dynamic SDK reads, callbacks or captured web bytes. The full required-slot sweep remains open; producers must register at the owning reader after target/contract branch selection, including conditional fallback semantics.

### Passive native recovery wait observations

Active-root public `status()` now reports a closed recovery phase, monotonic phase elapsed time, reconciliation attempt, and nested dispatcher/backend wait while the committed state is updating. Backend waits distinguish provider validation, recovery apply, restricted SQL, framework schema, application apply and HTTP readiness. These fields are in-memory observations after active-claim validation; they do not probe, persist state, retry or establish a recovery deadline. They are absent on Ready/stored/stopped roots. A whole Alchemy apply is one phase; per-workload queue/spawn/readiness attribution remains a follow-up. The original consumer recovery cause remains unproven.

### Native JetStream consumer request-step diagnostics — candidate

Source-owned failure metadata now names currentness-before/after or consumer info/add/update/delete, with a monotonic elapsed value and narrow timeout/connection/unknown transport class. The original exception and every fence remain unchanged; uncertain effects are never auto-retried. A manager-session fallback is deliberately aggregate: it does not distinguish connect, manager initialization or close. No endpoint, subject, credentials, error message or stack enters this diagnostic. There is no original consumer replay evidence for this diagnostic slice yet.

Original recovery evidence correction: six total HTTP200 samples were reported in development26, but only two also matched the replacement PID and listener. Six matched-listener samples comprised two200, one503 and three connection-unavailable observations. No complete-root Ready recovery was observed; these counts do not establish no respawn or continuous listener health.

### Failed initial Local root confirmation

The source successor adds the configured, zero-argument
`confirmFailedInitialApplicationRetirement()` action for one PostgreSQL failed
first root with complete original child and physical-teardown receipts. It
rechecks physical absence and retained volume metadata under an explicitly
released successor claim, preserves original API/native outcomes, and grants no
retained re-admission. Managed transports/backings and historical roots missing
receipts refuse. See `docs/native-local-failed-prefix-retirement.md`; this is
read-only physical confirmation, not full failed-root recovery qualification.

### Local query-admission required readers

Selected query receivers now register their internal HTTP/task admission secrets
and internal-placement handler secret in the existing native required-reader
manifest. Missing selected slots therefore refuse at native admission before
child startup. Unselected task branches add no task secret requirement;
Kubernetes receivers retain Secret projections and have no native manifest.
This extends registered coverage; it does not claim a complete reader sweep or
change credential issuance, runtime values, signed admission or endpoint policy.

Failed-initial confirmation follow-up: record a point-in-time observation date
and the acquired successor epoch. Confirmation advances the lease epoch but
preserves original API/native epochs; the old original-epoch partial-retirement
action then refuses. No restart grant follows from a stored confirmed journal;
a future continuation must bind the successor chain and re-observe custody.

### Failed-initial Local retained restart (bounded)

The privileged controller now offers `readmitFailedInitialApplication()` for a
fully observed failed INITIAL one-PostgreSQL root. It uses current compiler
materialization and original source-issued credential/child/data custody, a
released successor claim and separate journals, then the existing API-owned
Alchemy application lifetime. It preserves original unknown history and never
remints credentials or recreates/deletes retained volumes. Provider effects are
fenced to this attempt's exact created container ID; unknown successor effects
cannot be retried automatically.

Managed transports/backings, authored migrations, managed consumers and
historical roots lacking original credential custody remain unsupported and
refuse. Existing framework-schema startup is allowed. This source qualification
uses real SQLite/Alchemy/Node children with inert Docker/SQL; no original
consumer retained-data or crash-recovery result is claimed. See the failed-prefix
retirement document for the epoch chain and source/physical refusal contract.

Original credential-custody persistence is idempotent before native effects:
an existing seal is revalidated against its original fields and exact files,
without rewriting its original epoch or commitments. Changed evidence still
refuses. This does not enable effect-pending replay or historical backfill.

### Native same-lifetime source UPDATE comparison (bounded)

- Whole-graph admission provenance no longer alone changes a process restart
  digest. Full selected graph and credential proof validation remains required;
  actual environment rotation remains part of the private Alchemy comparison.
- Compiler-proven single-entrypoint generated HTTP layouts can reuse unchanged
  live children across generation-path changes. Their initial cwd is the private
  artifact root. Captured hosts, private-file/SecretRef readers, opaque location
  use and unsupported layouts retain generation cwd/full-path comparison.
- Readiness-derived endpoint dependencies replace PID-only caller dependencies;
  explicit recovery generations still refresh dependent sessions.
- Already completed, byte-identical v5/v6 migrations preserve their entire
  original declaration only in the same still-open scope. Both source sets are
  re-proven; changed SQL/membership requires fresh admission. No new SQL action,
  retained-root adoption, cold restart or fresh-authority relaxation is added.
- Evidence is neutral and bounded, with an inert migration effect. Original
  consumer UPDATE and all-workload/private-file update isolation remain open.

### Captured Local web host native imports and admission preflight

- Captured server JavaScript literal imports/exports/dynamic imports of the
  maintained DuckDB native packages are anchored to canonical installed files
  through the compiler -> runtime-duckdb -> node-api -> node-bindings dependency
  chain. Installed versions must match those owners' exact declarations. This
  is a host-bound dependency profile; it installs/copies no package and provides
  no native ABI or portability guarantee. Native CommonJS require references
  and unsupported @duckdb subpaths refuse explicitly.
- Original verified web inventories remain unchanged. Derived emitted files
  receive new sizes/digests, and bootstrap startup verifies that derived tree.
  The resolution recipe, declared versions, canonical anchors and entry-byte
  hashes participate in Local compilation/cache identity.
- Admission validates all declared captured server .mjs/.cjs/.js members,
  including unreferenced server-only chunks and literal server dependencies
  shared with the browser, plus native anchor entry bytes; browser-only entries
  outside that server closure are excluded. Genuine CommonJS uses a non-executing Node
  wrapper syntax check. Literal missing/unowned imports report workload and
  specifier before native start; computed imports and native ABI remain runtime
  qualification. Cache replay rechecks every derived inventory file, including
  JSON/package metadata and browser assets, for byte identity and containment.
- This repairs captured-host dependency delivery, not captured-host update
  isolation. Neither original application is source UPDATE-qualified by the
  supplier's neutral tests. Captured hosts remain path-sensitive; the bounded
  unchanged-process proof currently covers eligible generated HTTP entrypoints.

- UPDATE comparison scope correction: stable cwd is assigned only after a
  successful layout proof. Filesystem, path, process-spawn and Worker builtins
  keep generation-path comparison. The genuine public-issuer neutral bundle
  includes such framework imports and therefore falls back; unchanged-PID
  evidence is a labelled file-free executable fixture, not emitted-original
  isolation. Original stage-6 UPDATE still requires broader qualified placement.

### Same-lifetime recovery failure frontiers

Running-root recovery uses the same complete-root sequence whether domain or
retention records exist: native/provider custody checks, a recovery apply,
restricted SQL readiness, application apply, provider checks and HTTP readiness.
The executor does not branch on application table row counts. Runtime startup
and NATS readback can observe persisted state; this source slice does not
attribute the reported data-present timeout to a database, broker or workload.

Terminal recovery failures retain a source-owned `primaryFailure.recovery`
projection after the live status observation is cleared. It contains a closed
phase/check, sanitized bounded resource ID and numeric elapsed time. A precise
registered stream/consumer/process frontier takes precedence over a broad apply
phase. Stream requests and manager connect/open/operation/close are now labelled;
standalone retained-stream readiness uses the same observer. If request and close
both fail, the first registered request frontier survives while the original
close-error precedence and cause graph remain unchanged. Observation never adds
retries, probes, deadlines, authority, or data effects.

Labels cover failures escaping recovering reconciliation, checkReady, and the
instrumented leaf call sites. Replacement-Ready waits or timeouts outside them
remain unlabelled; capture live recoveryObservation().runtime.backend.check,
nodeId and elapsedMs while updating when the terminal failure is unnamed.
Labels identify the first escaped registration for an exception object, not
chronology: a reused or latched exception retains its earlier label. When an
operation and close both fail, the operation label replaces the close object's
label; reusing that close object likewise retains the inherited label. Elapsed
values measure the leaf request or current check, not whole recovery duration.
Standalone stream IDs use implementationId.stream; provider IDs use Alchemy IDs.

A failed operation can still leave `LOCAL_NATIVE_OPERATION_FRONTIER_UNRESOLVED`
after owning close. Physical deletion output is not a completed stopped/custody
receipt. The scheduling heavy-window guard is independent: releasing terminal
command PIDs releases CPU scheduling only; it does not clear deployment
quarantine, reset the claim/epoch, authorize adoption or delete retained data.

Evidence is neutral: real Alchemy/SQLite and public-controller/child lifecycle,
with inert NATS/SQL transports and modeled retained stream messages. No original
consumer recovery, live PostgreSQL/NATS data recovery, or public arbitrary
workflow/query request-wait diagnostic is qualified by this slice.

The accepted b3287579 incomplete-migration-generation P2 remains an intentional
fail-closed refusal in this successor. A real configured-root regression now
forces a recovery failure after completed migration, attempts an in-scope retry,
and proves the named refusal precedes further effects/SQL. No automatic retry,
scope reopen or cold adoption recovery is enabled or qualified.

### Native preflight follows default Node package conditions

Literal-import availability validation now uses the qualified Node22.22.1
default conditions (including node-addons and module-sync), disables esbuild's
implicit module condition, and uses the Node main field without exports. Captured
ESM can select a valid import/node/default branch even when a vendor-only module
branch is absent. A missing selected Node branch still refuses with workload and
specifier; containment, source digests and module-format guards remain enforced.
Deliberate runtime bundling keeps its existing module policy. Neutral paired
Node22.22.1 resolver-only probes execute no package code; older Node22 versions,
custom conditions, --no-addons and require-module flag variants,
ABI, named-export interop and original captured-host startup remain unqualified.

This release qualifies default package conditions and legacy main resolution
only. Extensionless relative or package-subpath imports, directory imports,
tsconfig paths/baseUrl aliases and NODE_PATH fallback remain unqualified as
Node-equivalent. Esbuild can accept these when Node ESM would reject them;
preflight success is not a complete runtime dependency-closure or startup proof.
Resolver-only neutral probes reproduce the extensionless, directory and tsconfig
alias gaps without executing application or dependency code.

### Transaction-bound participant paging and deterministic scan refusals

Promoted models add findPage with opaque active-transaction continuation and
1-through-100 raw-row pages plus one lookahead. Existing find remains capped at
101. Parameterized equality filters, native identity ordering, FOR UPDATE and
managed deletion visibility share the original participant transaction; expired,
foreign and changed-filter continuations refuse. Applications retain total-row
quotas and atomic overflow rejection. Multi-page reads preserve READ COMMITTED,
not an independent point-in-time rowset snapshot; cooperating writer locks need
application qualification. See docs/native-participant-paging.md.

Source-issued query/page contract errors travel as bounded closed non-retryable
codes through generated tasks and result observations. Caught child failures do not prematurely fail a running parent. The SDK child
result boundary restores the closed type, and an uncaught parent failure becomes
non-retryable too. HTTP workflow waits return HTTP500 and that code on an
authoritative terminal parent failure; unknown errors retain existing behavior. No raw task exception values enter this carrier.
Original snapshot/cleanup adoption and live Hatchet timing remain unqualified.

The development-skill catalog exposes optional model authoring guidance for the bounded findPage route; existing topic IDs and introspection entries remain unchanged.

## Compiler native-memory and concurrent-emission containment (unreleased)

Native compiler preparation has at most four concurrent items per emitter family;
maintained esbuild requests are serialized in the compiler child. Declared output
order and joined failures are preserved. CLI/cloud callers outside this native
scope retain their existing emission behavior. A persistent esbuild service can
serve many invocations: one PID's high-water RSS does not identify one build.
Existing stream-processor runtime batches already contain at most two entries;
gateway/source preparation previously started every item concurrently.

The privileged compiler policy accepts optional `maximumGroupRssMiB` (1..131072).
Its default is8192MiB, or twice an explicitly supplied `heapMiB` when omitted.
These are independent host operating defaults: one V8 allowance plus native-helper
headroom, adjustable before any root writes. The compiler child supplies a Go
`GOMEMLIMIT` target equal to its selected V8 allowance; this is a soft collector
target, not a hard RSS limit. The independent supplier Worker samples only the
owned detached group through the platform's fixed absolute `ps` tool. Initial
observation must succeed before authored discovery. Missing/invalid observation
or a sample exceeding the group budget refuses and stops only that own group.
A bounded private nonce-bound numeric record preserves the memory refusal class
across a killed/blocked child; it is never a workload or execution receipt.

The same Worker enforces a finite orphan deadline while the compiler loop blocks
or its parent dies. Group sampling includes native services launched by internal
Workers and probe overhead. Sampling/diagnostic latency permits overshoot; this
is not an instantaneous OS cap. Bundle rows report fixed purpose, execution/queue
time, output-path digest and observed group/esbuild peaks when sampled. Role labels
are diagnostic only. The original high-RSS invocation, reduced time/heap, sink
recovery and native-memory headroom remain controlled/original evidence obligations.

Local custody diagnostics now filter exact PGID from a bounded full process-table
read, rather than relying on BSD `ps -g` selection after the leader exits. The
250ms/64KiB probe and 256 matching-member bound stay finite; overflow reports
unavailable. This observation-only successor remains unqualified until its real
leaderless-group regression runs; it does not establish an EPERM cause or recovery.

Native compiler source reproof now names each failed comparison with a closed
`LOCAL_RUNTIME_SOURCE_REPROOF_*` code, including discovery, selected graph/plan,
parent/child runtime snapshots and captured-web consumption. Refusal conditions
and nonce-bound code-only child replies remain strict. A mismatch alone is not
proof of an authored source edit. New sites no longer use the generic source-change
message; consumers should match the documented closed code, not that older text.
See `docs/native-compiler-source-reproof.md` for first-check ordering and limits.
This diagnostic successor does not claim that the original unnamed refusal is
reproduced or repaired.

Workflow provenance now uses the same durable-location rule as ordinary callbacks:
compiler scratch discovery paths do not change an otherwise identical graph.
Authored locations, executable callback source and dependency resolution remain
intact. A neutral real-module probe reproduces the older scratch-path inequality;
the original unnamed refusal has not yet been causally assigned to this defect.

Legacy server graph and bundle provenance now also exclude compiler scratch
entrypoint locations after dependency analysis. Reactive, AI, operation-principal,
OAuth and authentication locations were traced through the existing central
filter. The public diagnostic inventory/reference includes all new reproof codes;
hosts matching the previous generic text must adopt these closed codes before a
replay. These changes still do not establish the original refusal's cause.

### Native JSON model structural schema identity

Native Drizzle JSON-column validators delegate JSON Schema emission to their
original structural schema. The narrowed runtime validator now retains that
original node registry alongside its predicate references. SDK emission can
therefore stabilize the delegated root's generated reference names without
changing the JSON predicate, emitter options, constraints or reference targets.
This applies to select, insert and update contracts, including schemas nested
in model operation graph metadata. Existing captured web artifacts must be
rebuilt to carry the resulting schema bytes and graph/catalog digests.

A neutral native JSON-column probe reproduces allocation-dependent schema bytes
on the prior adapter. This is a generic supplier correction; a named original
`model/structure` refusal is not, by itself, proof of that original's cause or
successful admission. Whole-graph reproof and its fail-fast ordering remain.

Unused definitions that are proven by the actual ArkType registry and reference
only already-canonical local targets are retained and named by structural order.
This supersedes blanket preservation of their generated names in the earlier
recursive-schema note. Definition bodies, annotation literals and reference
targets remain; authored names and unknown definitions retain their names. Generated definitions
with unresolved local generated targets retain their names; ordinary reference
rewriting still preserves targets when another definition is renamed. This bounded extension also stabilizes original
root definitions retained inside native model operation schema envelopes.

### Local process custody correlation and bounded initial reaping

The exact `ps -ax` PGID observer is already present in the prior development
cohort. Retirement diagnostics now correlate the original PID's process-table
state and group with PID probes before and after the table sample. A present PID
with no observed expected-group members has its own closed diagnostic class; it
is not classified as a zombie or accepted as absence. No raw rows, UID or command
arguments are emitted.

Initial and pre-signal group probes share at most one second of EPERM retry
grace, rechecking claim currentness each time. A successful kernel group probe
or ESRCH is required; the table cannot authorize signaling or cleanup. Original
child close is still joined. Persistent denial fails closed with its original
cause. Existing post-signal shutdown/reaping budgets are unchanged and use a
monotonic clock. Signal-send denials remain immediate failures.

A real neutral macOS zombie group reports EPERM and is visible as one zombie;
its owning parent then reaps it and kernel PID/group probes report ESRCH. The
original zero-row EPERM capture has not been reproduced or causally assigned.
Its failure was already inside the existing bounded post-signal wait, so this
initial-grace correction is not a claim that original recovery is fixed.

### Post-signal custody evidence (development qualification)

Custody failures in the existing post-SIGTERM and post-SIGKILL waits now name
`retirementStep`, elapsed wait milliseconds and the number of denied group
probes. These are bounded, value-free observations, not cleanup authority.
The wait budgets, signal policy, currentness fences and ESRCH-only absence rule
are unchanged. A zero-row process-table snapshot never ends retirement.
The one-second initial/pre-signal grace is a supplier policy for brief reaping
intervals, capped by the selected shutdown timeout; it does not extend the
post-signal shutdown budget or solve persistent EPERM.

The native JSON registry adapter is qualified against the exact ArkType 2.2.1
pin. Its compatibility regression explicitly requires requalification on a
version bump and checks all delegated select/insert/update definitions.

### Independent PID custody observation preparation

When the group table is empty/unavailable but a PID probe is present, a second
bounded direct-PID selection reports closed state, parent, group, session and
user classes. It emits no command, UID, parent PID, session value or raw row.
The extra probe has its own 250 ms/16 KiB bound. Different group or session is
custody disagreement, never authority to retarget a signal. ESRCH-only absence,
post-signal budgets and original-child close joining are unchanged. A real live
non-detached neutral child qualifies PID-present/zero-group diagnostics; the
original persistent EPERM cause remains open.

### Post-signal expiry-frontier reaping confirmation

The post-signal wait already retries EPERM before its existing deadline. A
currentness check or synchronous parent work can consume that budget before
libuv reaps an exited child. At a denied expiry frontier, retirement now drains
at most one complete queued-exit poll cycle (two check-phase yields), rechecks
currentness, and performs exactly one final kernel **group** query. Only ESRCH
can finish that wait; the original child's close event is still joined. The
polling timer is not restarted, and no new grace interval, signal, forced cleanup
or PID/table-based absence is introduced. Persistent denial still refuses and
records `retirementTerminalProbe=true`. Elapsed time can include currentness and
event-loop delays; this is not a strict wall-clock shutdown SLA.

A neutral real Node22/macOS fixture with a bounded parent-loop stall reproduces
the earlier one-denial/PID-present-before-table/PID-absent-after-table/zero-row
failure. The same shared wait succeeds after the final group ESRCH reproof.
This qualifies the mechanism, not the exact original parent's delay source or
an original service's recovery/teardown result.

### Experimental native immutable HTTP output reuse (unreleased)

A host may opt into `localRuntimeOutputReuse: 'eligible-http'` for one controller
lifetime. Default behavior stays off. Fresh source, selection, configuration and
execution proof remain mandatory. Only the existing conservative, complete
single-module HTTP launch scope can use content-described entrypoint/cwd placement;
other artifacts keep their clean paths. Published sets are pinned and re-proven
on compiler reissue. Clean owning close joins publisher retirement; uncertain
application retirement retains pins/lock and never deletes retained bytes.
The existing publisher quota falls back to clean placement when full; foreign or
corrupt state refuses. This is placement wiring, not a compilation-time speedup,
workflow/processor reuse or original-service unchanged-PID qualification. The real
query producer, same-controller response/PID gate and original application gate
remain required before release. See the lifetime map for the separate storage cap.

Unreleased Local owner diagnostic: the active private controller can observe one
selected Hatchet run and bounded task/child summaries during Ready or update.
It exposes no public HTTP route, credentials, inputs, outputs or provider error
messages; missing children remain unobserved. Source/inert tests are not live
qualification. Experimental HTTP output reuse also excludes genuinely lowered
SecretRef/private-file receivers before relocation, with two pure lowerings only
when the host opts in.

Unreleased Local workflow startup now prepares a positive selected-action,
registration-assigned-ID and fresh-heartbeat gate before publishing Ready. This addresses
the SDK legacy fixed-sleep gap; it does not establish the cause of any original
pending run. Missing/old worker fields fail closed within a 60-second deadline.
Real pinned-engine registration and first-dispatch qualification remain pending.

Qualification correction: Local registration uses genuine pinned-SDK worker IDs
checked against ACTIVE provider details and selected actions. It does not require
the unqualified REST lastListenerEstablished timestamp or claim a connected
stream/completed dispatch from that field. Unknown SDK layouts fail closed.

M2 limit: the real emitted query producer is currently ineligible for native
output reuse. Its character test remains an open roadmap promise. No original
query update, unchanged sibling PID, admission-time saving or update-time saving
is claimed. The Local registration/owner-observation intake is independent of
this default-off preparation.

### Internal Local generation capacity progress

Optional generation retention now emits bounded numeric capacity diagnostics in
the existing parent admission/update observation. Operators can distinguish
count, retained-byte, inventory and pin capacity refusals from reuse: exhaustion
still selects fresh clean compilation. No default/policy/authority change,
reservation recycling or output deletion. Per-root joined pin release and real
query original-path selection remain open; this is not M2 capability. The
`generationRetention` field is parent-only and contains no source paths or keys.
Source-only qualification precedes a future batched build/pack; released
d8238e35 is unchanged.

### Unreleased preparation: Local query workflow observer sender

The compiler now joins its selected query/workflow metadata, focused callback
factory and GET-only invocation composition behind the existing early refusal.
The receiver uses the same exact selected-edge resolution and refuses ambiguous
or missing handlers/workers. This is source preparation only; public workflow
observation from queries remains refused pending emitted/native qualification.

### Compiler iteration-cost attribution (source candidate)

Compilation observations now distinguish each maintained emitter family, the aggregate artifact-emission span, retained diagnostic packing, and artifact storage. The compiler-child codec and private durable observation sink accept the same fixed numeric phase vocabulary. These are inclusive timings: family spans include nested builds and must not be added to bundling or aggregate emission time. They preserve emission order, arguments, results and failure handling. This source slice neither enables compilation caching nor claims a performance improvement; controlled admission/update measurement remains required.

Compiler attribution also counts actual authored discovery module evaluations separately from discovery calls. Native source reproof and emission already share one owning discovery snapshot; a final bundle byte reproof does not evaluate it. Callback-preparation calls, actual preparation builds and unclosed imported-constructor probes are timed/counted independently; imported-constructor probes continue to bypass the pure preparation cache. These observations test repetition hypotheses without reusing a graph across compilations.

Source only: the unselected focused query bridge now derives its fixed compiler bootstrap from the actual native baseline and bounded authored-module read. It joins accepted work before releasing byte holds; no controller/CLI DEV selection, serving/PID or latency qualification.

Source only: the private exact-Ready native issuer now owns the fixed query compiler start/request lifetime. Claim-loss cancellation joins its writer while historical publication bytes remain held for application/API users; final issuer close joins preparations before publisher/storage close. No controller/CLI warm refresh selection, live child execution, served-edit latency or unchanged-PID qualification is claimed.

Source only: a private issuer now derives selected update materialization from its tracked nominal query preparation and registers byte retirement behind the existing Ready boundary. Copies/foreign tokens refuse before byte inspection. This does not yet connect controller/CLI warm refresh or enable DEV.

Source only: a private exact-controller query tracer now selects warm refresh through the existing serialized update/apply/Ready path. Public `updateApplication()` stays cold; no CLI/DEV selection or served-edit/PID qualification is claimed. The private close boundary joins held preparation and prevents new apply effects after close starts.

Source-only first M2 tracer preparation: the private priming result includes its exact compiler PID solely for read-only join evidence. The qualification observer now matches the genuine active Ready pending/epoch frontier and rejects a different activation/lifetime. An opt-in neutral query serving driver is prepared, not run; it retains full preflight, explicit selected fixture identity, existing API ownership and joined close. No DEV enablement, release, served number or original/PID qualification is claimed.

Test-only safety: labelled recovery-policy live cases now require explicit environment opt-in and matching injected active heavy claim before fixture effects (rechecked before each authority fork). Source test filters cannot enable them. No production or DEV policy change; no live run claimed.

M2 source follow-up (not selected or released): public query-child reuse additionally requires the gateway in the exact selected ApplicationHost HTTP artifact runtime-endpoint projection. Provider presence alone is insufficient. Negative controls cover missing/unassigned hosts, private gateways, subscriptions and private configuration. The new opt-in root-refresh gate is prepared for three sequential polling-watcher edits through no-argument `updateApplication()`; it has not run. Its structural-edit cold comparator includes re-priming and must be reported separately.

### Unreleased Local query iteration measurement and attribution

The opt-in root-query DEV source at c248c024 completed one neutral lifetime with
three serial polling-watcher saves through public `updateApplication()`: changed
HTTP responses in 41.994, 49.515 and 46.683 seconds, each retaining the sibling
PID/birth/configuration and joining the prior changed process. The structural
cold fallback took 82.090 seconds including re-prime; watcher/API close joined.
These are dependent shared-cache samples, with initial admission/startup/prime
excluded. They do not qualify the full CLI command, consumer applications, workflows, UI HMR,
CP2 or a default DEV policy. No package release follows from this measurement.

The following source successor uses the existing Node SHA-256 implementation
for a remaining pure deployment-value comparison, with the same canonical
policy and no cached proof/input. Compiler observations split unit currentness
into `compiler-unit-layout` and `compiler-unit-files`; both pre/post layout reads
and the full file-content proof remain. These timings are nested/inclusive,
not additive exclusive CPU attribution. Successor performance is unmeasured.

The producer and private cold/warm IPC now use one frozen phase vocabulary,
including the closed row bound. Real completed full-proof observations are
regressed through cold reply parsing, the warm child channel/encoder/decoder
and parent observation storage; unknown, duplicate, malformed and unfinished
request rows still refuse. This repairs the source successor before any new
serving measurement; the c248 measurement above remains unchanged.

### Unreleased Local DEV warm-session clock correction (source only)

The private, default-off query DEV tier now separates its persistent compiler
session from the cold compiler job timeout. Queueing and initialization retain
the configured cold timeout, individual requests retain their existing bound,
and each message still has a bounded send. A warm session has a finite minimum
thirty-minute wall budget (or the existing configured budget when larger); it
does not reset that clock after each edit. The independent parent-EOF/RSS/session
watchdogs remain, and an additional fixed startup watchdog independently enforces
the original initialization budget with both monotonic and wall clocks. The
startup watcher joins before Ready. No caller can select its PID, executable,
pipe, loader, credentials or resource graph. Cold compiler execution is unchanged.

A natural mocked-host regression failed when the old cold-job clock reached zero
after initialization; the corrected in-memory host remains usable and still
retires under its finite bounds. This is not a proved cause of the failed native
comparator: that attempt did not retain its warm host PID/watchdog cause. The
consumed run remains failed on its second edit; its first response was58.868s,
with no third edit/cold fallback and no clean API-close claim. Independent passive
teardown evidence supported a failure-only custody release. Concurrent whole-graph
probes also overlapped that run, so its timing is not a controlled speed comparison.

Future tracer failures retain only the existing closed close-progress state,
stage and bounded pending counts; a rejected close remains rejected. This source
batch has not selected a new runtime attempt or qualified an installed package,
consumer, default DEV route or thirty-second target. Planned session expiry may
still require a cold checkpoint; proactive re-prime before expiry remains open.

Private portable compiler execution-file publication DATA now has a strict codec
and pure name/version/relative-member translator. Exact workspace and archived
package metadata are separate finite identities; no workspace rewrite is guessed.
This source is unselected: archive publication, fixed-location installed loading
and packed consumer proof are still required. It does not make this cohort
M2-capable or change current warm authority, currentness or module eligibility.

The canonical cohort packer has an unqualified opt-in portable compiler-unit
publication path. It obtains exact package metadata from preliminary archives,
writes fixed derived compiler data through the maintained producer and refreshes
provenance before the usual two final archive passes. The default pack path
remains unchanged. Runtime source can read that portable data from its own fixed
workspace or installed package location, with euid/non-writable ownership, exact
metadata/toolchain/file seals and both currentness proofs; malformed portable
data never falls back to legacy. Unknown supplier modules remain ineligible.
Only the compiler's exact generated data/provenance names are excluded from
their own checkpoint seal; importing those names as runtime modules refuses.
These source paths are UNSELECTED: no actual archive publication, installed
loader, packed consumer or performance qualification is claimed by this note.

Private Local DEV toolchain preparation (source only): preserve the exact
published API/native pair in an isolated owned package layout, without changing
input permissions or using an ambient executable override. Child selection and
installed compiler qualification remain unimplemented; this is not a DEV release
or a new serving result.

The compiler directly declares esbuild 0.28.1, matching its existing supplier
lock/publication. The private capsule requires that exact published declaration
and matching API/native package versions. This is not a consumer dependency
override or qualification of a fresh installation.

Local DEV installed checkpoint (source only): an explicit v2 bootstrap contract
retains first-party/toolchain bytes while deriving the static vendor closure
from the actual original installation before application evaluation. Warm
reopen compares that original identity; malformed publications do not fall back.
No existing v1 publication is widened and no v2 pack/runtime is qualified yet.

Private toolchain DATA borrower (source only): independently reprove the exact
parent-published capsule without acquiring/releasing its writer. A borrowed
reference is not proof that another process has joined; the API issuer must keep
writer custody through actual compiler-child retirement. No native port is
selected by this component.

Private synchronous toolchain reproof (source only): check original publication
and API bytes plus all private capsule bytes, pointer and owner lock against the
original identities before synchronous transforms. This supplies no API load or
helper-process selection and does not replace the owned child watchdog.

Installed checkpoint bootstrap correction (source only): require its exact
self-contained canonical program before any import, verify observed program/API
source, reject unseen cached initialization and unknown code loads, and retain
original full currentness. The canonical producer gains a fixed guarded bundle
artifact. No new producer/Node-hook/native run or v2 pack is qualified yet.

### Unreleased source: installed compiler owned API and bootstrap initialization

Added private parent-writer/child-reader toolchain wiring, compiler-local checked API calls, original-unit identity participation and a maintained installed-v2 publication from exact packed compiler metadata. No new public executor selector or default development enablement is provided. Existing esbuild test adapters target the new compiler-local seam.

The canonical bootstrap now binds CommonJS filename/directory globals to its own module URL. Bootstrap refusal diagnostics distinguish initialization and checkpoint steps without forwarding program error text. The prior real `check=program` failure remains failed; causal replay and actual owned-port/install/serving qualification are still pending. Original native bytes remain sealed data; shared package inputs are not chmodded. No release, consumer eligibility or measured speedup is implied by this source entry.

Cold compilation progress exposes a closed runtime-footprint eligibility diagnostic after the actual compiler result, including the refusal subphase and bounded witness counters. It forwards no paths, hashes, credentials or unit references and changes no execution/currentness or warm eligibility policy. This source change is unbuilt and unqualified until its recorded gates; it is not a new M2 serving result.

The durable progress writer's independent closed codec also retains the footprint projection. This closes a source wiring gap that otherwise rejected the entire new progress snapshot; it adds no runtime compiler import to the worker and changes no execution policy.

### Local query DEV compiler asset declarations (source qualification pending)

The maintained warm-entry URL and its three watchdog URLs now use finite literal emitted members. Source-only footprint tests retain the prior TypeScript peer path. The installed checkpoint still withholds unknown computed vendor assets; module/byte/currentness checks and worker lifecycle policy are unchanged. This follows the b3f00fb4 cold-only diagnostic (53.565 s admission, original joined close), which observed an unavailable footprint at the module observer with source-unavailable/configuration-unclosed. The exact original rejected file is not yet observed; this is a concrete asset-contract correction, not a claim that installed eligibility or a serving target is fixed. No new pack, installed runtime or serving qualification is claimed here.

### Local DEV discovery placement (source qualification pending)

An active runtime-footprint discovery now places its default unique temporary bundle beneath the canonical selected source directory, using `.applik8s-tmp-discovery-XXXXXX`. It verifies that directory is already among the fixed footprint roots; the roots and read/currentness policy are unchanged. Existing explicit supplier discovery scopes and ordinary discovery keep their prior placement. The Local polling watcher excludes only reserved six-character-suffix discovery-directory components so compiler writes beneath `src` do not enqueue source updates. The retained 9b604332 cold-only run admitted and closed cleanly in 53.888 s but reported an unavailable root footprint; no new installed eligibility, application startup, serving SLI or whole CLI qualification is claimed by this source change.

Private local query artifact projection now brackets strict metadata derivation with one complete fresh before/after owner corridor. Both source/publication owners, membership, private inputs, byte currentness and close checks remain mandatory; no filesystem or authority proof is cached. Source controls do not establish a serving latency gain.

Private native query lowering now keeps strict artifact projection and the fixed lowerer/launch comparison inside one fresh before/after source-owner corridor. It repeats membership and nominal identity checks after joined reads; native entrypoint preflight and candidate issuance remain with their existing owner. No caller callback, filesystem proof cache or Ready authority is added. Installed latency remains to be measured.

Fresh baseline-normalized and edited-source discovery bundles in a genuine warm closure may now run as one bounded pair. Both read-only builds join before validation or failure returns; currentness, independent plugin instances, membership, externals and final source/unit proofs remain unchanged. Retained rebuilds also contribute to the existing inclusive bundling observation. No latency gain is established by this source change.

Private compiler startup diagnostics now retain an optional imminent bootstrap wall-fence advisory separately from the last startup phase. The fixed Worker can emit it shortly before its unchanged deadline, and the footprint entry forwards it through the existing correlated channel without awaiting it from the watchdog. No new file, descriptor, loader, readiness grant or budget extension is introduced; absence remains inconclusive and no earlier SIGKILL cause is established.

### Application message canonical digest (unreleased source, qualification pending)

Message observations now select Core's named JSON-compatible v1 policy instead
of locale collation. Core retains own prototype-named JSON keys and normalizes
sparse array indices through the selected undefined policy. Ordinary ASCII
vectors remain fixed; affected non-ASCII/numeric-key and formerly lossy edge
values require fresh owning observations and explicit retained-state evidence
before release. No historical digest, artifact, signature or unit identity is
rewritten or admitted through a legacy fallback. See
[the compatibility contract](docs/event-message-canonical-digest.md).

This source and its regressions are unexecuted. No new cohort, provider/consumer
qualification, release/default DEV enablement or M2 latency gain is claimed.

### Local compiler decoded startup deadline

After validating a cold compiler request, startup now hands off from the
30-second packet fence to that request's remaining deadline before opening the
compiler unit or loading the fixed entry. Warm initialization uses the same
handoff. The initial packet fence and the parent's absolute request deadline
remain; this adds no caller budget, authority, alternate entry or success grant.
The retained cold SIGKILL sender remains unknown, and source controls do not
establish a repaired serving journey or latency improvement.

### Local compiler installation metadata scheduling

Dependency lookup namespaces and digest transcript entries remain ordered. Independent canonical dependency path screens now share the existing finite metadata batches (at most 16), join every started observation before ordered queue insertion or failure, and repeat path/descriptor checks on package selection. No completed filesystem result, execution proof or authority is cached. Neutral controls compare the complete layout with serial scheduling, retain later mutation and ownership refusal, and cover batch failure joins. This source change has no measured serving improvement yet.

### URI schema format compatibility (unreleased source)

Structural JSON Schema `format: uri` now uses the maintained ArkType `string.url`
`URL.canParse` predicate. Validation keeps the accepted data unchanged, has no
relative base or URL fetch, and continues to refuse unimplemented formats.
Neutral authored/emitted/normalized union and nested controls accompany the
source correction; current execution and consumer qualification remain pending.
The validator source fingerprint changes: rebuild matched generated and captured
server/web artifacts with the exact new cohort. No installed patch, stale-callable
exemption, repaired HTTP journey or M2 performance gain is claimed.

### Local discovery reproof cost attribution

Warm request diagnostics now separate the joined fresh-build pair, its baseline
and edited build spans, the retained rebuild, and witness revalidation. Existing
concurrency and full proof checks remain. Numeric observations are inclusive,
carry no paths or authority, and do not establish a serving performance gain.

### Joined warm discovery checks (unreleased source)

Warm discovery checks overlap the existing retained-context rebuild with fresh
resolver builds and join all accepted work before validation or failure returns.
Prime validation and all byte/currentness, membership and closure checks remain.
Close joins the complete batch before disposing the same context. Independent
admission/update diagnostics also retain all five discovery phase labels through
the durable parent/child codec. This source candidate has no measured serving
latency gain yet.

### Cold compiler-unit refusal diagnostics (unreleased source)

Cold compilation retains the original closed compiler-unit opening check in its
unavailable footprint result and durable parent observation. Unknown errors
remain generic; paths, exception messages, causes and stacks are never exported.
Cold completion without a unit still withholds warm eligibility, and warm unit
opening still refuses. This diagnostic source does not repair eligibility or
establish startup, recovery or serving performance.

### Compiler writer retirement after failed application close (unreleased source)

After accepted operations join, Local close also retires its compiler writers
when application retirement failed. Writer-only retirement denies new work,
requests cancellation and joins early/late initializers while keeping historical
native, candidate and output storage holds. Full pin release still requires
clean application retirement. Unknown writer joins remain sticky failures.
This source correction does not establish physical retirement or a repaired
serving journey.

## Controlled Local process-host restart

The privileged open Local API controller can request one current process host restart by node and expected Ready revision. The existing provider joins its owned child retirement before Alchemy invalidation and same-root reconciliation; the original claim and Ready CAS remain required. No caller PID or signal input is accepted. Exact installed journey qualification remains pending.

- Native parser source integration (unqualified): the existing API-owned isolated
  resource boundary selects the maintained ordered batch planner/parser session;
  ordinary CLI checks remain in-process and every file/currentness check remains.
  Current source/real-child/original-journey qualification and any latency gain
  are pending; no new runtime flag, loader or default DEV enablement is granted.

Compatibility: the explicit private qualification retains its strict capacity
refusal. A normal API session may keep the original serial checker when the
bounded planner reaches its internally branded capacity before any child.
Capacity-unexamined inputs retain the old incremental validation and mutation
semantics; that branch earns no whole-set snapshot or validation proof. Any
refusal actually reached by planning or a dispatched member propagates with no
retry. Successful batch plans snapshot the complete set before dispatch. No
parser/process/transport cap, currentness check or owning join is relaxed.

Normal batch sizing also respects the existing ten-minute aggregate owner cap:
use at most floor(aggregateCap / perMemberTimeout) members, bounded by the
unchanged128-entry transport cap. If one member policy exceeds that aggregate
cap, keep its original single-member owner. Explicit strict qualification keeps
its original planner. No timeout or aggregate limit is increased; per-member
timeouts, queue/currentness and joined retirement remain owned by the existing
process code. Affected regression, type, lint and real-child qualification remain pending for this integration.

Nested ordinary native scopes each retire their own batch-selection session.
An active outer ordinary scope cannot keep a settled inner selection alive;
only the explicit strict qualification retains its intended enclosing lifetime.
Resolved and rejected inner callbacks are both covered by the authored controls;
those affected regressions remain pending actual execution.

- Added an unrun real-entry regression for native preflight batch adoption through the normal API scope, keeping application module evaluation forbidden. Existing transport-only real-entry cases do not stand in for this route; separate current-built physical qualification remains required.

- Added closed source/transform association for module-intrinsics dependency
  parse refusals, preserving existing transform fallback and syntax acceptance.
  Messages contain fixed labels/counts and exact-text hashes, with no raw path,
  source or exception. Six neutral controls are authored/unrun; this diagnostic
  is not an eligibility/startup repair or a qualified runtime result.

### Native protected transaction candidate — source integration in progress

The current source candidate joins the original SQL attempt, including nested
edits, through one private recording-clock frame. Participant point locks bind
the physical table and complete identity, including absence. A completed range
read records selected point identities but does not provide predicate/phantom
isolation. Complete participant writes stay registered through their final SQL
and ownership check. Unawaited accepted work prevents commit and is joined on
retirement; it does not become detached application work.

Pure query/page argument validation happens before provider dispatch. Invalid
arguments can be caught without poisoning the transaction; an accepted provider
or ownership failure remains sticky. PostgreSQL savepoints have matching private
checkpoints. Rolling back a clock first captured after a savepoint loses the
business lock/time frontier permanently in that attempt: only fixed kernel
rejection settlement remains possible. A new transaction retry starts fresh.
A clock captured before that savepoint remains bound to its earlier held locks.

Protected time is not yet supported for managed-lifecycle model graphs: those
paths refuse capture until their additional lifecycle decision locks are part
of the frontier. Existing unprotected managed operations retain their behavior.
`context.now` remains envelope time. Captured time is used by owning durable
metadata only after successful capture; a rolled-back capture is not reused.

Independent generated HTTP result lookup is limited to canonical-assigned
native write routes. A current canonical backing grant is mandatory; a public
classification, stale principal role, receipt DTO or digest is not authority.
Public/application-policy routes retain their original current-writer admission.
Reader receipts cannot authorize new writes. Writer policy and original input,
identity, catalog, target, context and persisted receipt checks remain separate.

This section describes the complete source candidate. Ordinary source gates,
restricted PostgreSQL concurrency/RLS, exact new artifacts and original consumer
adoption remain separate evidence. It grants no runtime or release qualification
and does not relabel historical neutral serving results to this descendant.

- Selected HTTP/query callback dependency preparation now retains and independently
  re-proves ordered resolver inputs through the existing compiler-owned lookup
  table. Exact source/context changes miss replay; no application module is
  embedded wholesale and no runtime build-tool fallback or execution grant is added.
  Installed startup and consumer qualification remain separate.

- Native HTTP original-result lookup now requires source-issued owning completion
  before an outer callback can return data. Caught denials, changed returns and
  cross-request values cannot manufacture that proof; accepted pending work joins.
  Ordinary role-based invocation admission remains available before retained SQL
  without granting independent reader authority. Real application qualification
  and broader retained-runtime acceptance remain separate.

### Typed HTTP callback dependency metadata

HTTP handlers now retain the existing complete dependency record through graph lowering, matching authorization and webhook policy metadata. Independent source/context reproof remains required; legacy unkeyed server dependencies keep their previous path. Neutral roundtrip/factory controls are added; this source correction alone establishes no startup, serving or consumer qualification.

### Stream processor groups (unreleased source)

A named `processor.group` now runs its handlers in one process, on Local and on
Kubernetes (it was Kubernetes Pod co-location only, and refused on Local). Each
handler runs in its own worker thread with its own runtime, store, checkpoint and
scoped variables, so on Local its own database connection and login role. A failed
handler thread restarts without stopping the others. Members must agree on the
shared process's image, replicas and resources. AWS profiles refuse groups. See
[the contract](docs/stream-processor-groups.md).

### Reactive emission diagnostic boundaries (unreleased source)

Compiler-owned reactive emission now records fixed substages through the existing
artifact Result and strict child-reply decoder. Unknown failures can distinguish
planning, gateway and other reactive families from output finalization without
transporting exception text or paths. These are diagnostic observations only;
source, runtime and consumer qualification remain separate.

Stream-processor failure frontier (unqualified source): retain fixed closed
substage labels for layout, semantic contracts, callback writes, runtime source,
runtime environment contract, batch work and artifact completion. Preserve
emission order, original thrown identity, settlement and all runtime guards.
Execution-file decoder vocabularies are runtime-frozen and share a lexical
lookup; existing labels/legacy grammar remain. Source qualification, artifacts,
consumer adoption and actual Ready/serving remain separate.

Local preflight lexical cost (unqualified source): after the ordinary parser and
supplier startup-binding checks, ESM entries whose canonical output contains no
loader-global candidate skip only the redundant marker transform. Escaped ASCII
identifiers still take the full checker. Import resolution, current byte reads,
CommonJS grammar, cache bounds and isolated ownership are unchanged. This source
change has no measured compiler, startup, warm-edit or consumer speed claim.

Local CLI protected sources (unqualified source): an explicit Local-only private
nonsecret manifest binds exact Secret references/files to the selected profile,
uses the existing metadata capture API and forwards original nominal objects to
the same API owner. No credential values/environment fallback/role shortcut or
currentness/custody relaxation. Neutral regressions and actual artifact/consumer
adoption remain separately required.

### Internal compiler layout-refusal observation (source only)

Private layout failures now retain their bounded source-issued check, logical
phase and finite native system code across the checkpoint catch. Existing
error messages and refusal behavior remain unchanged. The observation omits
paths, messages, stacks and causes and grants no layout, unit, currentness or
execution authority. Source regression and exact artifact/runtime qualification
remain separate; no capacity, deadline, permission or default DEV policy changes.

### Compiler bundle failure diagnostics

Canonical checkpoint and bootstrap publication now retain finite own NativeError codes at the bundle rejection boundary. The portable producer preserves only this closed diagnostic DATA across retirement; original refusals, source/currentness checks, native custody and publication requirements are unchanged. This supplies no new runtime or consumer qualification.

### Owned compiler build refusal context (source only)

The private owned build callback now retains a finite syscall category and a
nullable comparison to its already-issued executable on actual NativeError
failures. Error paths and messages are not emitted; getters and causes are not
read. Original errors, currentness checks, native custody, permissions and
budgets are unchanged. Source controls and future artifact/runtime qualification
are separate; no new serving performance is claimed.

- Internal compiler diagnostics classify a bounded own build-error message into closed, path-free categories. This heuristic changes no bundle refusal, currentness, loader or lifecycle authority and does not expose message text.

- Compiler diagnostics cover documented locationless/plugin build-error forms and preserve source-issued operation DATA across the existing build/currentness aggregate. Original refusals, error identities, authority and lifecycle guards remain unchanged; categories do not establish an OS or loader cause.

- Keep a bounded private checkpoint resolve/load role snapshot on real bundle refusals; the observer falls through without supplying modules or bytes. Attempted roles do not identify a failed file or relax source, alias, currentness, loader or custody guards.

- Add a bounded, reported-only checkpoint onEnd read-error/request correlation using source-issued package metadata; preserve default resolution, original refusals, privacy/currentness and all admission/custody limits. No failed-file or permission conclusion is implied.

- Preserve unknown request membership after diagnostic load-observation loss and keep completion truncation sticky; pair finite privacy checks with the exact decoder. This changes no resolver, read permission, eligibility or lifecycle guard.

- Private checkpoint diagnostics distinguish reported installation ancestors
  from unrelated outside targets using bounded lexical equality. No path,
  fingerprint, filesystem read, resolution replacement or permission grant is
  added. File callback correlation does not prove directory access or cause.

### Gateway callback graph-mismatch diagnostics (unreleased source)

Classify authentication, readiness and command-authorization callback source
and location differences, including typed profile cases, within the existing
closed graph-mismatch vocabulary. Provider configuration and unknown gateway
fields retain their previous treatment. Graph acceptance, authorization,
protocol fields and diagnostic bounds are unchanged; source qualification and
packed consumer adoption remain separate.

### Canonical cohort catalog contract (unreleased source)

Reject a duplicate-plus-omission publish order and exercise the producer's
actual scoped/unscoped archive-name formatter from the existing contract test.
No package count, source/provenance check, installer result or publication
authority changes. Source and artifact qualification remain separate.

### Retained-generation inventory refusal diagnostics (unreleased source)

The existing parent-owned retention observation can include the last inventory
capacity limit (entries, bytes or depth), its observed amount and unchanged
maximum. The visitor records only finite path-free scalars from its own refusal;
the strict admission writer validates the same optional closed shape. Missing
details remain absent, and older count-only samples remain accepted. Joined
reads, currentness/error precedence, optional clean-cold fallback, baseline
origin checks and all inventory/retention caps are unchanged. This is source
diagnostic preparation, not an application startup repair or serving result.

### Explicit Local API-host generation capacity (unreleased source)

The maintained Local constructor can snapshot the existing finite retention
policy through localRuntimeGenerationRetentionHostPolicy. Defaults and all
origin/currentness/cap guards remain unchanged. Neutral controls cover the
cold inventory limit, the next full reservation under an insufficient aggregate,
and protected cold/warm pins plus pending recovery capacity. Test-only scopes,
application/HTTP/environment data and retained-output packing remain distinct.
This is source preparation, not an arbitrary blanket increase or evidence of
Ready, warm eligibility, consumer adoption, performance or recovery.

A successful clean-cold capacity fallback now has negative source provenance
only: required query warm startup returns the closed
LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED code before creating its compiler
owner. No warm origin or pin is synthesized; clones/diagnostic counters keep
the existing origin refusal. A real cold-lowering/inert-writer regression covers
that composition; native Ready and consumer qualification remain pending.

- Required root-query warm compilation refuses missing retained capacity at the
  original cold compiler boundary, before later lowering and launch validation.
  Optional cold fallback, full native/Ready baseline admission and all storage
  ceilings remain unchanged. Serving performance remains separately qualified.

- Retained local output reuse compares producer-owned composed lowering rather
  than equating emitted artifacts with the full process closure. Selected authority
  processes and framework credential augmentation retain exact input provenance;
  private placement, currentness and original Ready checks remain mandatory.

### Issuer-owned retained discovery scratch (unreleased source)

Retained compilation prepares one stable private discovery allocation through
the original output-reuse lifetime and captured generation policy. Cold/warm
inputs keep original parent association; copied IPC data does not become a
parent grant. The fixed child writes bounded private discovery output only
after full envelope validation and preserves cold bytes for warm reproof.
Memory-only final source reproof creates no extra output directories. Existing
capacity, byte/load/currentness, cancellation and joined-close contracts remain;
there is no source-ignore rule, cleanup, cap increase or new application option.
This is source preparation pending source and real consumer qualification.

- Retained discovery preparation rechecks cancellation, original deadline and
  retirement after each new asynchronous proof. Joined writer failure permits
  only delivery of its actual issued closed compiler failure; positive/copy
  results still refuse. Neutral regression declarations include deferred-proof
  inverses and the real discovery/error-projection/deferred-delivery composition.
  These controls and source changes remain unqualified until actually checked.

- Local generation reproof diagnostics distinguish initial directory proof, bounded inventory observation, completed-inventory comparison and final directory proof. Error/refusal behavior, full reproof and original storage limits remain unchanged.

### Local compilation preflight dispatch diagnostics

Compilation observations now distinguish non-isolated parent validation, isolated
parent integrity checking, and single/batch parser-owner invocations with four
fixed numeric phases. The compiler IPC and independent server observation writer
accept the same vocabulary. These counters describe invocation/settlement, not
successful child starts or joins; nested timings remain inclusive. Parser inputs,
budgets, currentness, fallback and launch authority are unchanged. This Source
change does not update historical artifacts or establish consumer performance.

### Local compiler failed-discovery diagnostics

The public `localRuntimeCompilerDiscoveryFailure(error)` helper can return
Source-issued closed stage/native-kind/known-code metadata for the exact failed
local compilation Error. The existing refusal and all execution/currentness
checks remain intact. Strict paired compiler transport rejects malformed or
wrong-code metadata; arbitrary messages, stacks, paths and unknown codes are
omitted. Metadata is historical negative evidence, never a unique-cause,
authority, successful completion or performance claim. Qualified artifact
adoption is required; Source implementation does not update installed tuples.

- Retained discovery outputs use the established reserved scratch namespace so gateway callback provenance does not depend on random discovery paths. Exact census, budgets, roots, token/currentness and authored-location comparisons remain strict. Neutral writer/serializer checks do not qualify a consumer lifetime.

### Failed discovery syntax observations

- Preserve the existing callback-source parser's fixed code in the closed
  negative discovery projection, including strict reply decoding and the owning
  parent Error. Do not expose its private diagnostic payload or infer its origin.
- Characterize syntax, linkage and explicit initializer failures at the existing
  evaluation boundary. This is diagnostic Source work, not an original failure
  repair, a new parser/runtime policy, or a serving/performance qualification.

### Closed application failure observation (Source integration)

A passive exact-error observer retains only existing fixed class/code/phase/check/startup labels. It never reads exception properties at lookup time or projects private messages, paths or values. Unavailable remains explicit; source, artifact and original-journey qualification are separate.

### Closed route-transform failure observation (Source integration)

The negative discovery corridor can retain an explicit finite producer transform
label without opening private diagnostics, hashes or counts. Strict decoding and
failed-reply/parent identities remain. It distinguishes transform paths only,
not a failing module, repair, retry or successful startup.

### Discovery observation identity across the owning Worker/server boundary

The paired discovery Worker reply can retain existing closed failure metadata
through structured-clone Result delivery and the native server's existing refusal
and close composition. The public compiler failure accessor remains passive;
unknown, copied, malformed, wrong-request and arbitrary nested failures stay
unavailable. Existing error messages, Result semantics, private diagnostic opacity,
startup DTO, admission guards and retirement behavior are preserved. Source-only
regressions do not qualify the rebuilt Worker, installed artifact or application.

### Authoring-tool dependency origin after discovery bundling

Lazy callback compilation anchors the ordinary esbuild dependency to the defining
package's public self-entry instead of a relocated discovery bundle. Exact caught
failures can expose a finite module-load/API-shape/transform-call frontier through
the correlated negative compiler observation, without exposing private errors or
changing the original fallback. Neutral Source controls are not a real native-tool,
installed application, Ready or customer-performance result.

### Versioned authoring and review guidance (Source candidate)

The development skill catalog can name its package-relative authoring/review
entrypoint, and the package includes the matching guidance and reference assets.
The default catalog label matches the owning package version; it does not attest
installed compatibility. A Source-accounting checker routes the named public
surface baseline to guidance or explicit exclusions. It requires matching Source
and an already available TypeScript dependency, performs no deployment, and does
not establish application behavior, provider guarantees or release qualification.

### Authoring-tool origin in detached discovery output (Source candidate)

Discovery and host-composition source transforms can retain the defining SDK
facade file URL for its lazy authoring-tool lookup. The transform recognizes the
exact SDK self-resolution expression in that package-owned facade; unrelated
modules and generated serving bundles keep their existing behavior. Existing
resolution dependencies, Source/member proofs, operation authority and failure
fallback remain. Source controls use neutral metadata and a fake tool only;
real compiler bundling, installed adoption, Ready and serving remain unqualified.

Detached authoring-origin Source qualification correction: strict indexed-access types exposed unchecked AST argument/output entries in the candidate helper. Explicit guards replace those unchecked accesses; original failed QA and accepted prior Source snapshot remain retained. This is Source correction only, with no current build, installed/startup or performance result.

### Private compiler layout operation observations (unreleased Source)

- Exact Source-issued layout failures retain a path-free operation/counter
  companion through the existing checkpoint observation. Per-error snapshots
  preserve ordered batch failure attribution; original error identities,
  filesystem/currentness guards, resolver semantics, caps and digest transcript
  are unchanged. Qualification and original application readiness remain open.

- Starter identity callbacks support an optional preserving projection argument in selected server-side composition. Verification, workspace checks, original identity, restricted output, cancellation joins and canonical admission remain in the existing runtime; one-argument behavior and the selected provider assembly are unchanged.

### Private compiler failure coordinate

Required root-query cold failures preserve the original parent generation directory nonenumerably on the original Error for explicit owner-private capture. Public diagnostics and IPC remain path-free; this does not grant generation adoption, file reads or successful custody.

### Static runtime definition dependency coverage

The compiler checkpoint now traces the maintained runtime-AI definition entry through normal package resolution. Transitive modules require the same exact byte, asset, layout and currentness proofs; no vendor root or module name gains a bypass. The fixed entry is not evaluated.

Cold compiler failure diagnosis preserves fixed checkpoint/bootstrap/layout/toolchain/API/witness check labels through existing wrappers and the existing correlated refusal-phase channel. No path, message, cause, stack, new read access or eligibility is transported. This is a diagnostic correction; successful installed admission and warm serving remain separate evidence.

Checkpoint asset refusals now carry a fixed pre-build toolchain, unsupported literal-URL, or noncallable-input site through the existing closed bootstrap phase channel. The original fatal asset check, predicates, limits and private handling are unchanged; operands, paths and exception bodies are not transported. Source diagnostics do not establish a historical cause or successful installed admission.

### Compiler native-file observation

Native discovery Source observation uses one bounded descriptor SHA stream in
the existing witness session, retaining full currentness/EOF/realpath checks and
original native-loader fallthrough. Concurrent reads reserve existing count and
byte budgets before awaiting; pending snapshots cannot authorize reuse. No
compiler-unit coverage exemption, complete-closure flag, output reuse or serving
performance result is introduced. Actual native/consumer measurement remains open.

### Compiler standalone parsed-input traversal

The existing production standalone metafile extractor now walks deep parsed
import closures iteratively, retaining depth-first order, cycles, tree-shaken
dependencies and original membership/shared-chunk refusals. This changes no
compiler/planner/witness capacity or reuse authority. Existing private baseline
codec/store/lifecycle modules are reused; actual concrete driver/target witness
association and native/consumer feedback remain open.

### Compiler queued target membership

The existing emission join captures its target-array membership before any
emitter starts. Bounded workers cannot pick up later caller replacements,
appends, deletions or truncation. Both routes refuse missing slots after joining
accepted work and preserve explicit undefined/falsy items, original result and
failure order and concurrency policy. Item objects are not copied or certified;
actual consumed-byte/currentness and private-baseline checks remain separate.
No new executor, registry, target selector or runtime/serving result is added.

### Private target-input baseline association

An internal, unselected adapter associates per-target parsed metafile inputs
with exact fresh file-witness DATA and joins the existing private snapshot
codec. Missing/virtual/ambiguous inputs, conflicting fragments and bounded work
refuse association. Joined snapshots remain closed:false with no caller
promotion option; actual configuration/plugin/resolution/unit/output proof and
concrete driver/emitter/CLI selection remain open. No store, registry, public
API, execution grant or serving-performance result is introduced.

### Owned parser input to private baseline association

The unselected private input loader and target adapter share exact canonical
v2 parser-byte DATA with path/loader/returned-byte count and the existing
witness digest. This closes their virtual/file representation mismatch without
a pathname reread, legacy byte-count inference or new registry. Conflicting or
unknown frames refuse; joined snapshots remain closed:false. Neutral owned-file
and inert callback controls are not a Native/parser/service/serving result.
- Internal workflow preparation now finishes its genuine generated-write batch before a separate shared target-build operation; both remain on the ordinary emitter path. Shallow identity drift refuses before/after build. This does not qualify a persistent driver, Native execution, reuse or performance.
- Workflow contract preparation now reuses the normal catalog/authority/caller/provider projection before directory creation and captures original emission options across that await. This private Source change adds no execution or reuse grant.

### Workflow virtual parser-input association

The normal workflow preparation now declares its fixed virtual heartbeat input
before the SDK starts. Its actual callback records the original module bytes in
the existing witness session; the final input check requires a fresh callback
occurrence and exact declared/observed digest and SDK byte count. Private target
association retains virtual dependency edges and rejects ambiguous file/virtual
names. Publication receives the captured pre-build intent rather than rereading
mutable worker choices. The emitted heartbeat body is unchanged. No new store,
target selector or complete-closure flag is introduced; snapshots remain
closed:false and the concrete current/consumed driver and runtime feedback stay
open.

### Shared workflow output delivery

The normal workflow compiler's internal output-delivery choice now supports
actual SDK-returned bytes through the SAME fixed build policy and fresh ordered
plugins. Ordinary file output remains the default. Bytes mode adds write:false,
retains generated paths and captures real output vectors before scope awaits.
Genuine preparation precedes this operation; private publication uses those bytes
without a temporary target-output file reread. Six neutral Source controls,
current noEmit types and scoped lint pass; target SDK results are inert in those
controls. This is not a concrete persistent driver, current-input proof, complete
closure, Native serving or performance result.

### Witnessed workflow generated-input currentness

Witnessed workflow compilation now checks the original generated file bytes before starting the SDK and rechecks prepared identities after the read waits. Actual parser-consumption checks still catch later changes. Ordinary unwitnessed emission is unchanged; this supplies no complete-closure, reuse, runtime or performance qualification.

### Local startup source-inventory attribution

The existing numeric compilation observation now separates web capture, migration inventory, captured server-module analysis and maintained native-import discovery. The same frozen phase vocabulary feeds producer and process/request decoders. Measurements remain inclusive, path-free diagnostics; they do not cache, skip, reorder or qualify source bytes, change admission or establish a startup performance result.

Compiler discovery witness follow-up (source candidate): existing-key checks at the exact shared witness cap preserve original change checks without consuming a new slot. Actual rereads retain cumulative byte charging and pending new-file slot reservations. The first failing resolver or retained-build witness now carries a closed, path-free limit and numeric observation through startup/refusal and the issued initialization diagnostic. Bounds, original refusal, full currentness, and retirement remain unchanged. Focused source qualification and real application feedback are pending; no Ready or performance result is claimed.

Required discovery reproof now rejects at callback boundaries once its unchanged witness capacity is exhausted, while joining accepted builds and original end fencing. Ordinary cold discovery has no explicit witness and retains its original path. This bounds wasted work after a known proof failure; it does not prove the cause or timing of a prior application failure.

Private server-retained continuation Source groundwork (unselected): closed bounded state/binding/limit records, random opaque pointers, original-record readback, post-commit expiry reproof, CAS revoke and joined close. No public export, crypto protocol, real durable/atomic-capacity adapter, current-read-rights factory, native route or runtime qualification. Neutral controls are authored but UNRUN while the current M2 application owns the shared execution window.

Continuation Source self-review successor also scopes lookup coordinates to expected principal DATA before storage lookup, freezes issue results before repository code observes them, and fences reentrant clocks after observation. These are private unselected mechanisms, not current-rights proof. All43 intended continuation controls remain UNRUN; current M2 artifact/run is unchanged.

The same private continuation successor binds an explicit owner-local pending-operation ceiling and nondecreasing observed clock floor. Neither replaces genuine store-global quotas, trusted restart time or current-rights ownership. All43 intended controls remain UNRUN; no runtime/factory/store selection.

The private continuation owner also refuses same-owner repository reentry before another outer transaction. All43 intended Source controls remain UNRUN; no runtime or SQL qualification.

Compiler discovery resolution representation candidate: intern exact query DATA into bounded participant frames while preserving plugin/registration identity, explicit marker contexts, original callback results and complete fresh-snapshot comparison. Shared 16,384 slots, native independent caps, currentness and cumulative read charges remain; the counted resolution unit changes from callback row to complete query frame with new 16-part/16-KiB/4-MiB closed bounds. Focused qualification:124/124 tests/seven files,23 selected type roots zero errors, lint zero errors/warnings. No Ready/performance result; original changed application feedback remains pending. See docs/compiler-discovery-resolution-witness-frames.md.

Private process-local retained-continuation repository Source candidate (unselected): actual serialized bounded instance/namespace/principal full-record counters, original-content CAS, expiry retirement, sticky logical rollback, captured-scope refusal and joined outer shutdown. Volatile one-process ownership only; no durable/global/current-rights/provider/route/public selection. Twenty new actual-component controls authored UNRUN; prior43+143 private cases remain UNRUN. Compiler/consumer qualification is separate.

- Compiler discovery metadata: losslessly factor repeated resolution text in
  independent session/native ledgers; include full dictionaries in canonical
  snapshot/currentness and byte-cache copy/comparison. Numeric 4-MiB ceilings,
  logical tuple/frame limits, mixed witness slots and read budgets remain;
  encoded-metadata admission is explicitly a changed counting unit. Neutral
  differential, economics, malformed-data, atomic refusal and cache controls
  passed 140/140 with 26 selected type roots; real application feedback remains separate.

- Experimental public browser mutation Source groundwork: typed `postPublic`
  intent uses the existing HTTP registrar, callback instrumentation, graph lowering,
  selected assembly-profile configuration and operation catalog to derive canonical
  policy-set DATA and a private existing-publisher deployment binding. Origin uses
  the existing nonsecret URL configuration binding; no principal or request origin
  supplies authority. The original policy writer retains locks, full-map/CAS checks,
  revision updates and outer commit. Public runtime emission still refuses before
  HTTP output; atomic budget/replay/result/business-effect composition is not enabled.
  New neutral controls are authored UNRUN; no build, deployed route or serving gain.

Warm query timeout diagnostics also retain the last of six fixed child steps and the actual parent stage/advance/terminal flags. Each mark uses the existing owned channel and request lifetime; it grants no proof, completion or budget extension. Missing marks remain unobserved. This narrows a future failure and does not establish the cause or repair the observed application timeout.

The local diagnostic writer accepts the four fixed runtime-source phases already emitted by the compiler, retaining web and migration timing snapshots under the same private numeric schema and storage/I/O limits. Unknown labels and payload fields still refuse; no runtime or execution authority changes.

## Historical Release Flagships (v0.2 – v0.6, moved from README.md)

### v0.6 Flagship: Native Models and Live Applications

v0.6 lets one Drizzle table remain the relational schema authority while gaining derived ArkType contracts and a common Applik8s model facet. Applications can declare trusted context, PostgreSQL RLS, bounded queries, durable replayable streams, ClickHouse projections, authenticated subscriptions, and browser stores from the same inspectable application graph. Generated migrations, gateways, projection workers, provider infrastructure, RBAC, and network policy remain explicit deployment artifacts.

The full-stack path is framework-neutral beneath its first TanStack Start adapter: `@applik8s/vite` generates browser/server facades and a Fetch-compatible gateway, `GuestBookEntry.create(...)` and named views share one authored model contract, and `ApplicationHost.kubernetes(...)` builds the immutable web artifact into the TypeKro-managed application. Start with [`examples/guestbook-start`](examples/guestbook-start) or [`examples/chirp-start`](examples/chirp-start). See [`docs/native-models-and-live-queries.md`](docs/native-models-and-live-queries.md), [`docs/v0.6-foundation.md`](docs/v0.6-foundation.md), and [`docs/v0.6-scorecard.md`](docs/v0.6-scorecard.md).

### v0.5 Flagship: Durable Tenant Orchestration

v0.5 adds provider-neutral durable tasks and workflows with a pinned PostgreSQL-only Hatchet implementation and bounded, named Kubernetes connections. The Tenant Platform (`examples/tenant-platform-v05.ts`) models tenant onboarding and decommissioning with retry-safe external-effect tasks, durable approval waits, cancellation, compensation, explicit operator intervention, canonical transitions committed through the v0.4 model transaction boundary, and stable-identity ExternalDNS publication. See [`docs/workflows.md`](docs/workflows.md), [`docs/kubernetes-connections.md`](docs/kubernetes-connections.md), [`docs/dns-publication.md`](docs/dns-publication.md), and [`docs/v0.5-scorecard.md`](docs/v0.5-scorecard.md).

### v0.4 & v0.4.1 Flagship: Durable Tenant Behavior and Measured Scaling

v0.4 added typed, durable application behavior over Drizzle-compatible model declarations (`Model.create`, `Model.update`, `Model.delete`, committed lifecycle handlers) lowered to PostgreSQL inbox/result/history/outbox semantics, generated processors, NATS JetStream resources, retry/dead-letter behavior, and TypeKro-owned lifecycle, alongside tree-shaken `@kubernetes/client-node` inside WASM reconciliation closures. v0.4.1 added measured manual scaling contracts for inferred processors (`bun run check:v041:performance`). See [`docs/commands.md`](docs/commands.md), [`docs/release-evidence-v0.4.md`](docs/release-evidence-v0.4.md), and [`docs/release-evidence-v0.4.1.md`](docs/release-evidence-v0.4.1.md).

### v0.3 Flagship: Tenant Platform App

v0.3 froze the app-shaped substrate (`examples/tenant-platform.ts`): one TypeScript app declaring CRDs, storage-backed models, HTTP routes, reconciliation, repair/cleanup jobs, and generated TypeKro Kubernetes artifacts. See [`docs/v0.3-first-run.md`](docs/v0.3-first-run.md).

### v0.2 Flagship: TypeKro-Native GuestBook and WASM Operator Host

v0.2 added integrated application composition (`examples/guestbook.ts`) and the canonical WASM Kubernetes operator example (`examples/imagejob.ts`), compiling TypeScript `ImageJob.on.reconcile` / `ImageJob.on.finalize` listeners with WASI HTTP S3 access into a Rust operator host with CRD, RBAC, and server-side apply plans. See [`docs/imagejob-golden-path.md`](docs/imagejob-golden-path.md) and [`docs/release-evidence-v0.2.md`](docs/release-evidence-v0.2.md).
