# Local finite jobs: implementation and qualification

The private Job controller enforces `maximumRequestBytes` while reading through
the shared gateway JSON reader, after its existing bearer-credential check and
before admission-envelope decoding or Job/store operations. Crossing chunks
refuse with `request_too_large`/413 without pulling the remaining body or waiting
for cancellation. Invalid UTF-8, duplicate decoded JSON keys and malformed JSON
refuse with `invalid_json`/400; valid nonobject envelopes retain the existing
`job_controller_request_invalid`/400 response. Abort interrupts a pending read.
The reader does not bound a chunk already allocated by the transport or supply a
new overall timeout; those remain transport responsibilities. Neutral stream
regressions are separate from generated/installed controller qualification.

Status: generated-process qualification passes; packed starter acceptance remains open.

Generated local jobs with `JobRuntime.local({ persistence: 'application-database' })`
use the existing PostgreSQL job store and durable worker kernel. The local supervisor
owns the generated process, allocated loopback port and database projection. Run
identity includes the stable local project deployment identity, so a process restart
does not create a new deployment. Memory persistence remains a conformance runtime
and is rejected by generated local lowering.

The generated HTTP client delegates to the declared job-controller endpoint and
uses the application's internal-operation signing credential. Controllers configured
with an admission decoder require a verified envelope for start and all follow-up
actions. Attach, outcome, progress and cancellation require the run's original causal
principal identity, trusted-context digest and authority revision. An opaque run
reference and the controller credential alone do not authorize a different caller.

The remote runtime's `admission` callback resolves the current caller on every
request, including polling. A generated HTTP handle escaping its admitted request
scope fails closed. Upgrade controller and caller artifacts together: old clients
that omit follow-up admission are rejected by the repaired generated controller.

Current evidence includes compiler artifact generation, local supervisor wiring,
and the generated PostgreSQL-backed process vertical described below. Controller
regressions first reproduced four foreign-principal successes, then proved denial
and original-owner access. The generated process also proves whole-attempt retry,
lease-expiry recovery, result reattachment after process replacement, and running
cancellation. These are controlled generated-process tests, not real identity-provider
or installed-starter qualification. Package adoption, public identity, and starter
acceptance remain required. See the application-authoring stabilization goal for the
complete acceptance contract.

## Retained idempotency and ownership

The existing persisted scope hash is preserved. When a key resolves to an existing
run, both the reference runtime and durable runtime check its stable causal owner
before returning a handle or dispatching work. A different principal sharing context,
authority revision and key receives `JOB_IDEMPOTENCY_CONFLICT`; the original caller
can still replay its exact retained run. This conservative conflict policy does not
create independent runs for colliding callers. Changing the persisted hash to add
principal identity without a legacy lookup/migration could repeat existing effects
on upgrade and is deliberately not done here.

Source regressions prove foreign denial, original replay and one effect. PostgreSQL
generated-worker evidence now covers this path; packed-worker adoption remains required.

## Generated-process evidence

The compiler's opt-in `application-local-jobs.vertical.test.ts` now emits and starts
its actual local job artifact against PostgreSQL. Through signed controller requests
it proves a failed first attempt succeeds on retry, completed results survive child
replacement, an interrupted active attempt is reclaimed after lease expiry under
the same run reference, and running cancellation reaches a cancelled terminal state.
The test uses controlled service admission and an isolated non-superuser database;
it removes its child processes and test artifacts. This is generated-source runtime
evidence, not an installed HTTP starter or live identity-provider acceptance.

## Public HTTP failures

Generated typed HTTP routes preserve stable job-controller failures: denied retained
run access is403, missing runs/jobs are404, and an idempotency conflict is409. Unknown
controller/provider failures remain500. The controller preserves the stable
`JOB_IDEMPOTENCY_CONFLICT` code instead of flattening it to a generic bad request.
Actual public starter responses remain part of the installed acceptance campaign.

## Stable intent across context and authority changes

The runtime owner approved a conservative extension to the original context-scoped
job identity contract. Within the same application, deployment, job and causal
owner, reusing a retained logical key with changed input or execution scope must
conflict before dispatch. It must not expose the earlier scope's result. Same-scope,
same-input replay continues to return the original reference and retained outcome.

Source implementation is complete for this extension, not yet packaged or qualified end to end. The
reference runtime and durable deterministic store pass six context/authority/both
rotation regressions. The PostgreSQL campaign passes thirteen tests, including new
and legacy-shaped rows, same-scope backfill, concurrent replay versus changed scope,
changed input, foreign callers, more than 500 legacy candidates, and ambiguous
historical matches. Six independent clients concurrently initialize fresh and pre-migration
schemas; old row fields remain unchanged. Competing new intents admit one run.
Historical scope hashes, result digests and rows are preserved.
The campaign also exposed a separate claim-loop race, repaired and documented in
[job worker serialization](job-worker-claim-serialization.md).

### Upgrade and evidence boundaries

The additive `intent_key` reservation hashes application/deployment/job/key and
causal owner. Existing execution-scope hashes are unchanged. Under an intent
advisory transaction lock, PostgreSQL checks the unique reservation or reconstructs
candidate historical scopes using their retained admission and the retry's identity
basis. Ambiguous matches conflict; a unique compatible replay backfills only the
reservation. The raw idempotency key is not persisted by this migration.

Stop old admission writers before upgrading; mixed old/new writers are not qualified.
Application and deployment identity must remain stable across the upgrade. A change
to either identity creates a different logical namespace and is not deduplicated.

Legacy scans fetch 500 candidates per page and continue until exhaustion or proven
ambiguity. No candidate-count cap silently permits another execution. Total scan
work is unbounded with historical volume and occupies a connection and transaction
lock; large-history performance remains unqualified. New reserved intents use an
indexed lookup. Schema initialization uses the existing processor schema transaction lock because
jobs initialize the shared public stream table too. Fresh/old schema initialization
and concurrent new-intent regressions pass. Exact packed-worker migration, other
provider qualification and maintained-line integration remain open.

### Generated worker boundary after the intent change

The maintained generated-worker test now sends signed controller HTTP requests
through a real emitted Node process backed by PostgreSQL. After replacing that
process, context-only, authority-only and combined changes each receive 409 on the
retained start key and 403 on the prior result lookup. The original admission still
returns its exact run reference and unchanged terminal outcome. The same test
continues through interrupted running work, lease-expiry recovery and running
cancellation. All three compiler job tests pass in the owned PostgreSQL campaign.

This verifies emitted source artifacts and the private controller boundary. It is
not a packed-package upgrade or the starter's public HTTP/real-identity campaign.
Those remain required, alongside the other stabilization gates.

### Assembly-profile configuration

Local job generation reads the selected assembly profile's `jobRuntime` configuration
for persistence, concurrency and retention, while retaining support for direct
provider configuration. A selected profile is authoritative; generation must not
silently use defaults from the authored graph. The regression lowers an actual
profile plan and checks emitted limits. The PostgreSQL generated-worker campaign
also selects its durable provider through a profile; all four compiler job tests
pass. Fresh packed starter startup and maintained-line adoption remain open.

### Local scheduled job dispatch

Exported jobs also expose a generated scheduler start surface. For the local durable
provider, that surface resolves its private controller through the supervisor's
runtime endpoint binding, retaining signed admission and occurrence idempotency.
The schedule-control artifact declares the controller dependency so endpoint
injection and startup ordering use the existing supervisor contract. Memory-only
providers are rejected; Kubernetes controllers retain their service endpoint.

The exact packed starter exposed this gap after the profile repair. Compiler tests
now verify generated schedule-control endpoint metadata and memory rejection.
Actual packed public dispatch and recovery remain required before acceptance.

Provider restart recovery also persists an expiring dispatch claim. Only the
current claim epoch may publish a provider receipt; a delayed creator that loses
the race durably records exact cleanup custody before retirement, even if
cancellation has already become terminal. Cleanup remains restart-recoverable
after terminalization, while a receipt matching the currently owned physical
identity is never deleted merely because its logical attempt is older. Cleanup
obligations are processed independently, fence fresh dispatch while unresolved,
and cannot be adopted as current provider ownership until cleanup converges.
Kubernetes treats only `Complete=True` and `Failed=True` Job conditions as
terminal; failed Pod counters alone remain ordinary native backoff.
Deterministic and PostgreSQL stores retain monotonically advancing worker epochs;
provider dispatch ownership advances when a retained intent is taken over.
Provider workloads that terminate before their first worker claim consume the
attempt budget. Kubernetes recovery removes an owned completed Job before
starting the next logical attempt. AWS recovery uses service-valid active/stopped
discovery and chunks complete task descriptions at the ECS 100-task boundary.

### HTTP job binding startup

Generated HTTP routes construct job handles only after their remote runtime and
admission codec are initialized. The handles retain a lazy request-scope resolver;
initialization does not capture a caller or grant authority. An emitted HTTP process
regression shares the real PostgreSQL-backed job controller and checks readiness.
Job admission attaches telemetry only when the graph supplies observability; an
application without it must still initialize its signed admission codec.
Its identity provider is controlled, so this does not replace the real-session
packed starter campaign.

### Attach-only HTTP handlers

Callback dependency discovery retains the owning Job handle for `Job.attach(...)`,
as it does for `Job.start(...)`. Result and cancellation handlers can live in a
separate module and need no manual dependency map. Generated handlers receive the
remote binding instead of reconstructing an application and deterministic runtime.
The current request still supplies admission, and the controller retains its owner,
context and authority checks. Compiler pipeline coverage verifies both follow-up
routes across separate job, handler and application modules; public retained-run
and foreign-owner qualification remains required.
