# Native admission observations

The in-process native controller's `admit()` result includes an optional
`admissionObservation`. The passive `admissionObservation()` getter returns the
most recently started admission's current/completed snapshot. It does not call
`status()`, rediscover source, probe a service, read state or commit a record.
Use that getter while admission is pending instead of polling `status()`.

Observations contain a fixed compilation phase vocabulary, numeric durations,
call/active/failure counts and numeric process memory statistics. They contain
no application/workload identifiers, source, paths, environment values,
configuration, exception messages or stacks. The callback result and original
error are preserved. Observations are excluded from authority records,
selection/workload digests, receipts and cache identity; they confer no grant.

Phases cover issuer admission, discovery, source inventory, compilation/emission,
bundling, preflight, artifact inventory, launch comparison proof, lowering,
cache revalidation and cache hit/miss counts. Emission includes its nested work.
Durations are inclusive; concurrent/nested durations must not be added as an
exclusive breakdown. Memory maxima are sampled at phase boundaries and may
miss synchronous peaks. `maximumRssKiB` is the process high-water mark, including
prior work; it cannot attribute allocations to a phase. Worker-thread RSS is
process-wide, and separate esbuild/native children are not included. Discovery
currently reports parent elapsed time rather than a child allocation profile.

A completed result is not proof admission is cheap. Native compilation and cached-generation revalidation now use the qualified
parser process boundary. Whole-admission attribution and original replay remain
pending; the emitted files are not executed in parser measurements. A compiler-emission process must preserve parent-owned
credential origins and nominal workload issuance; serialized proof flags or
workload clones cannot substitute for that authority.

Compilation memoization remains per issuer/controller. Unchanged reissuance can
reuse the same genuine workload result while still performing discovery,
source checks and cache revalidation. A separate fresh controller does not have
a shared compiled-result cache. Diagnostic cache counters are synchronous so
they do not introduce a yield before the compilation promise is installed.


## Durable incremental observations and cold checks

Each native controller admission now writes numeric diagnostic snapshots beneath
its private artifact root at `owner-diagnostics/admission-observations/<uuid>/`.
`latest.json` is a cumulative atomic replacement (0600, directory 0700), while
`history.jsonl` is bounded to 256 records/512 KiB. Latest updates continue after the
history cap. Phase/cache transitions and a five-second passive timer capture
snapshots without invoking status, discovery or a health probe. Initial issuer
discovery and TypeKro's own discovery both contribute to the discovery phase.
Successful admission returns the currently observed `admissionObservationPersistence`
when diagnostic startup succeeds; it may be active and unflushed. The result is
not a terminal flush receipt. The final cumulative snapshot and closure proceed
in the background; a prompt process exit may leave the preceding snapshot. These
fields never enter operation records or workload/cache identities.

The fixed supplier diagnostic Worker owns setup, write operations and file close,
with diagnostic-only 250 ms waits on its own event loop. Worker startup has a
5 second budget; joined direct callers may await close for at most 1 second once
the caller can run. The native API uses a detached handle: it awaits neither
startup nor close, and the diagnostic Worker/timers cannot retain its process.
Caller IPC retains one in-flight and one coalesced latest numeric packet
(at most 256 KiB); coalesced optional history is counted as dropped. Unavailable
or timed-out diagnostics do not replace admission results or failures, release
custody, or delay the owning lifecycle indefinitely. An abort can leave the last
completed atomic snapshot; asynchronous writes can lag the start of a synchronous
phase. Parent heap samples and inclusive phase times retain their existing
limitations. This is attribution tooling, not proof the admission target is met.

Cold compilation runs parser/import checks during its inventory, then re-hashes
all exact output/private-file bytes before issue using bounded streaming checks.
It no longer allocates a second parser AST merely to repeat that same cold check.
A cached generation retains full parser/import-resolution validation, because
its dependency paths can have changed. Neither path repairs tampered output.

## Parser host policy

Both native constructors accept `localRuntimePreflightHostPolicy: {heapMiB,
timeoutMs}` as a privileged host option. Defaults remain 2048 MiB V8 old-space and
60,000ms per member, including queue wait. The policy is copied/frozen before
asynchronous opening, accepts exactly two own enumerable data properties and
refuses accessors, extra keys, proxies and invalid numeric bounds. Heap is 8..16384
MiB; timeout is 1..2147483647 ms. There is no HTTP/graph/environment fallback.
A different host may explicitly choose greater headroom for large valid members;
that does not establish a hard total RSS cap or the original admission target.
The captured policy also applies on cached revalidation and does not change
workload/cache identity. CLI and native now share one parser implementation.

Validator contribution has been measured and isolated from the API parent;
the original whole-admission root cause remains unattributed. Application-specific
admission targets and measured child/esbuild memory belong in owner evidence,
not in a framework-wide performance guarantee. No achievement is claimed.


## Bounded retention (successor)

The host retains at most eight diagnostic directories per purpose (admission
and update) in one private artifact root. Each independent quota bounds newly
owned history/latest/temporary payloads to at most 6 MiB plus eight UUID
reservations: at most 12 MiB and sixteen reservations across both purposes.
Foreign pre-existing data is not included in that payload guarantee.
An exclusive permanent reservation precedes each new UUID directory. Existing
entries count against capacity, including legacy observation directories;
failed reservations stay consumed. Parallel creators cannot reuse a slot.
No prior directory is deleted, overwritten or adopted to reclaim capacity.

At capacity, diagnostic status is unavailable with reason `retention-cap`;
application admission proceeds with its passive in-memory observation. Retained
diagnostics remain available to archive through the operator's artifact policy.
Old binaries still writing concurrently are outside this new retention
qualification. The cap does not authorize deployment state/root cleanup or
changing the managed physical data lifetime. This is not a rolling-history
rotation policy and existing retained roots are not silently migrated.

## Compiler emission process (source successor)

`localRuntimeCompilerHostPolicy` controls one serialized supplier-owned compiler
process with4096MiB old-space and3600000ms defaults. It has the same strict
heap/time numeric bounds as parser policy, is copied/frozen before root writes,
and is neither an application/profile option nor an HTTP/environment override.
The deadline includes queue time. A result is accepted only after original child
close and proven absence of its owned process group; uncertainty poisons future
launches in that host instance. No in-process fallback or changed lease TTL exists.

The parent retains nominal credential origins, selected workload lowering and
all execution authority. The child evaluates genuine caller-authored discovery,
emits source-owned artifacts and returns bounded metadata. The parent matches
manifest and captured bytes, migrations, private-file/credential references and
original selected bindings before workload issuance. Private IPC contains no
credential values or compiled workload proofs. A final byte-only discovery
rebuild refuses imported-source changes after emission, without a second module
evaluation. The compiler child may run native/esbuild helpers in its owned group.
V8 heap policy does not cap their RSS or total machine memory.

`compilerProcess.observation` is the latest child phase/memory snapshot;
`compilerProcess.bundling` holds at most256 completed build rows. Parent memory
remains in the outer observation. Bundle rows include a numeric index, entry
count, duration and SHA256 of the JSON array of output paths sorted as strings.
A manifest output path can be hashed using the same algorithm to correlate it.
An outdir build identifies its directory; multi-entry builds share their timing.
These inclusive times are not exclusive per-workload CPU attribution. Diagnostics
carry no raw paths, application names, private configuration or exception text.
At most4096 child progress frames are forwarded; additional diagnostic events
cannot affect compilation success. Atomic latest snapshots allow128KiB; history
and retention limits remain bounded. Events can coalesce at the existing sink.
The original whole-admission CPU/memory target remains an intake obligation.

Caller-authored discovery code executes in the child, as it already does in the
maintained discovery worker. This is a memory/lifetime boundary, not a security
sandbox against code in that same process. Nonce/digest correlation separates
jobs; it does not replace original-source selection, parent artifact validation
or nominal execution authority. No subprocess protocol may mint those proofs.

Source checks are point-in-time observations. They do not promise an atomic
snapshot of a concurrently mutated source tree (including an A-to-B-to-A change
between reads). Own-group retirement covers supplier children/helpers in that
group; arbitrary detached processes created by caller-authored discovery code
are not included. Original source/currentness and lifecycle fences remain
required independently of these compiler containment observations.

The child also starts a supplier Worker with the remaining launch budget. Its
independent timer signals only the still-live compiler process's own detached
group if the main compiler loop blocks or the parent dies. The API's monotonic
queue-inclusive deadline remains the primary fence; the child timer starts after
supplier module initialization/request validation, so it is a separate finite
orphan fence rather than a cross-process clock equality claim. It grants no
application teardown authority and never targets a caller-selected PID/group.

## Native group RSS and build concurrency (source successor)

Compiler policy adds optional `maximumGroupRssMiB`, captured before writes with
numeric bounds1..131072MiB. Default8192MiB supplies one4096MiB V8 allowance plus
native-helper headroom. When a caller supplies a two-field policy, the captured
RSS budget defaults to twice that chosen V8 allowance; an operator can choose
another explicit RSS budget. Policy affects resource refusal, not workload/cache
identity. Child `GOMEMLIMIT` equals the captured heap allowance as a soft Go GC
target, [not a hard memory cap](https://go.dev/doc/gc-guide#Memory_limit).

The independent compiler Worker requires an initial own-group observation before
source evaluation, then samples at250ms without overlapping probes. It uses only
`/bin/ps` on macOS or `/usr/bin/ps` on Linux and selects the detached root's group
or session. Every counted row must have its exact PGID and the root row must be
present. No machine-wide process listing is used. Thus native helpers launched
by internal Node Workers are included without assuming main-thread PID tracing
is complete. The probe has its own250ms timeout and64KiB/256-row bound. Failures
or over-budget samples write a best-effort2KiB private nonce/digest-bound record
within250ms and stop only the still-live own group. Actual child close and group
absence still precede parent result issuance. Sampled RSS can overshoot between
observations and during bounded diagnostic writes; it is not a hard OS limit.

Each native emitter family prepares at most four items concurrently, and the
child's maintained esbuild invocations run one at a time. Returned order and the
first declared failure remain unchanged after joining all work. This bounds the
previous all-items gateway/processor preparation; existing processor output
batches stay at most two entries. CLI/cloud outside the native scope retain their
existing policy. Bundle rows separately record execution/queue duration and fixed
`discovery`, `emission` or `source-reproof` purpose. Sampled group and esbuild RSS
peaks may be absent on short invocations, may miss spikes, and are not exclusive
allocation attribution. `esbuild` is a command-basename diagnostic role label,
not a binary-identity or custody proof; raw command/path text is never emitted.

Moving emission removes the measured long compiler work from the API event loop.
The diagnostic writer also runs on its own fixed supplier Worker, so an API-loop
stall does not delay its filesystem completion callbacks or 250 ms I/O timers.
The real blocked-caller regression observes a durable latest snapshot during a
two-second synchronous stall. It does not prove the original consumer disk timeout
was caused by that stall or that the original workload now meets its cost targets.
The named `io-timeout` status remains available for real disk or Worker delays.
No application code or authority executes in this diagnostic Worker; its captured
private root is the only path input. Raw Worker errors/stdout/stderr are discarded.
Worker teardown does not grant operation teardown or lease-release authority.

The fixed server-owned workflow authority module is also bundled in the compiler
child when the emitted inventory contains a workflow gateway. The parent verifies
its exact output path, bytes and digest and still assigns the listener and owns
all runtime authority. No arbitrary executable/loader selection is added. Runtime
inventory file reads are bounded before allocation and re-prove descriptor/named
identity after reading. Final lowering and launch comparison proofs stay in the
API parent and require independent measurements. The child must pass a final
memory observation before sending success; disconnect cannot hide an already
observed over-budget diagnostic behind an earlier success frame.

Bounded preparation limits concurrently active items, not the retained prepared
cohort: processor preparation still keeps its complete result array before
output batches. Managed-model/migration emission also uses the observed build
queue; parser transform/resolution calls remain in their maintained validator,
covered by owned-group RSS when executed in the compiler child. Whole-cohort
retention and any residual parent source inspection still need measurements.

## Compiler containment limits at development intake

The owned compiler group fence covers its emission process and same-group native
children. Parent-side discovery remains in its existing Worker/service outside
that group fence; parent memory and total admission time require independent
measurement. Child discovery and final source reproof may increase wall time.
Select finite compiler headroom through the privileged host constructor option
using measured workload needs; defaults are not an admission guarantee.

Unconfirmed retirement poisons future compiler launches in that API process. An
API process restart clears the process-local poison, but grants no retained-root
adoption, resource cleanup or lease release. A failed or overdue group probe
refuses compilation: permission denial is not absence. Source reproof remains a
point-in-time digest check and does not defeat A-B-A source mutation.


## Explicit source-update progress

`updateObservation()` is a passive process-local getter for the most recently
started explicit `updateApplication()`: `preparation`, `apply`, or `ready-commit`,
with monotonic total/phase elapsed milliseconds and `active`/`complete`/`failed`.
It remains readable after failure or controller close. Queued updates do not
replace it until they actually start. It calls no authority, source or health
probe; the snapshot is not an update receipt or application health assertion.

Preparation uses the existing compilation observer, including child emission,
serial entrypoint preflight, cache and inventory counters. The nested compilation
snapshot covers the whole update and has inclusive durations; an active snapshot
with no active compiler phase during `apply` is expected. After the existing active-claim
validation, status adds `updateObservation` separately from `applicationState`.
Its optional numeric sink uses private `update-observations/<uuid>` storage.
Admissions and updates have independent eight-slot quotas beneath the same
`owner-diagnostics` parent. Slots are permanent, including abandoned reservations;
no slot is freed by close and no file is automatically deleted or reused. After
eight observations of one purpose, its later durable diagnostics report
`unavailable`/`retention-cap`; its passive process-local getter still works. One
purpose cannot consume or invalidate the other purpose's slots. This is bounded
retention, not an unlimited iteration history or rolling cleanup. Durable files
include closed refresh/apply-readiness/Ready-commit phase counters; the outer phase/elapsed projection is process-local. Apply includes
its owned readiness waits. Preflight rows include best-effort observed entry-file
`inputBytes`, counted per validation call (including repeats/assets), not unique
closure bytes or integrity evidence; failed size samples are omitted. Diagnostic start/flush errors never replace
update outcomes and are not awaited. A diagnostic snapshot may lag or remain unflushed at exit.

During preparation, `status()` can still describe the old Ready serving root.
The authority commits `updating` only after selected compilation returns.
`admissionObservation()` describes admission, and `recoveryObservation()` describes
passive recovery; neither is explicit source-update progress. The update getter
now distinguishes these cases without changing that authority commit order.
This is diagnostic instrumentation, not incremental compilation or an update
latency improvement. An edited source still misses the whole-generation cache.


A preparation failure preserves the old serving lifetime; failure during apply
or Ready commit follows the existing lifetime-failure path. Observation `complete`
records inner update completion only: an overlapping close can still make the
owning public update reject as controller-retired. Queued updates replace the
snapshot only when they begin. The assembled status observation is typed numeric
diagnostic data, not a separately validated portable authority record.

Entry-size sampling waits at most 250 ms once the caller event loop can run and
ignores failed, late or non-regular/symlink samples. The actual integrity/parser
checks remain separate and retain their own behavior. The 256-record history cap
can fill before a long update finishes; latest.json continues cumulative atomic
replacement after that cap, until the diagnostic writer becomes unavailable.


When an internal compiler-host generation policy is active, parent snapshots may
include numeric `generationRetention`: owner state, configured limits, allocated/
completed generation counts, charged bytes, active/released pins and cumulative
capacity refusals. This makes clean fallback visible without inferring a cache
hit. No paths, source keys or inventory digests are included. The field reports
only the latest registry observation; absence is not a successful reuse or
capacity assertion. Compiler-child observations cannot carry this issuer field.
The generation policy remains default-off; ordinary intake has no such registry.


## Native query preparation attribution

The `query-native-lowering` envelope includes fresh artifact-set and Ready
baseline proofs, the synchronous maintained workload lowerer, replacement
checks and launch identity work. Its duration is not pure lowering or SHA cost.
Nested closed numeric phases distinguish `query-native-artifact-proof`,
`query-native-baseline-proof`, `query-native-workload-lowering`,
`query-native-replacement-check`, `query-native-launch-context` and
`query-native-launch-proof`. The before and after proofs still execute on every
call and aggregate into the same respective phase. Each artifact launch proof
is a call, without recording artifact identities or paths.

`query-native-value-comparison` separately measures the synchronous full-value
comparisons in this module. All values are normalized and digested afresh.
These observations neither supply nominal membership nor cache filesystem,
source, credential, currentness, digest or authority checks. The fixed phase
vocabulary is shared with the existing private IPC decoder and request codec.
The durable writer keeps an independent closed vocabulary to avoid runtime
compiler imports. Both admission and update latest/history paths are checked
against every producer phase, including parent and nested child snapshots;
unknown labels still reject the snapshot.
Nested durations and process CPU overlap; they are not exclusive partitions,
and observation overhead is included. No performance improvement or consumer
qualification follows from this diagnostic source change.

The private fixed native-lowering proof corridor combines strict artifact metadata projection and fixed lowering/launch comparison between fresh source-owner proofs. Its `query-native-artifact-proof` clock now covers that entire corridor once per lowering call, including nested baseline, workload, replacement and launch phases. The labels remain closed numeric DATA; cumulative counts and inclusive times are not exclusive partitions or directly comparable to the prior two-corridor artifact projection clock. Native entrypoint preflight and candidate/Ready issuance remain separate mandatory owners. No caller callback or filesystem/currentness/authority cache is introduced.

The warm discovery closure records retained context rebuilds under the existing bundling phase as well as fresh proof builds. Counts and inclusive time therefore cover more work than the earlier five-call clock. A fixed eligible closure can schedule its fresh baseline-normalized and edited-source read-only builds as a pair; it joins both, consumes results in baseline-then-edited order and retains the existing observed-esbuild queue when present. No result escapes either failed build or the final source/unit proofs. This changes scheduling/observation, not eligibility or source proof.


The fixed footprint bootstrap monitor may forward an imminent wall-deadline advisory through the existing correlated startup channel. Cold and warm owners retain that advisory separately from the last startup phase. The cold parent waits for its failed-child retirement before projecting the error. Warm initialization can reject while retirement remains unconfirmed; its diagnostic is not a retirement receipt, and the original close must still join. It is not proof of the kill source or healthy startup. A blocked main loop can lose the advisory; missing data remains unobserved. The original bootstrap, initialization, parent, memory and own-group retirement bounds are unchanged. This diagnostic source work does not repair or qualify a failed cold fallback.

## Explicit Local API-host generation capacity

The privileged openApiLocalNativeOperationController constructor accepts
localRuntimeGenerationRetentionHostPolicy using the existing compiler
LocalRuntimeGenerationRetentionPolicy type. The policy is finite, captured
and frozen before private writes. It is not application/profile configuration,
an HTTP DTO, ambient environment, private consumer import or another lifecycle.
An explicit normal host policy cannot coexist with test-only qualification.

Undefined preserves DEV defaults: eight allocations, 8 GiB aggregate storage,
sixteen pins, 50,000 per-generation entries, 1 GiB and depth sixteen.
A large multi-process application output measured 277 MB, above the earlier 256 MiB bound,
which refused its first retained generation and the required query tier with it.
Retained debug/output packing has a separate host budget. It does not grant
retained generation capacity, a warm baseline or execution authority.

A next allocation must reserve inventory.maximumBytes in addition to currently
charged logical bytes, before creating its directory. Successful completion
charges actual bytes; pending/failed allocations retain the full reservation.
A completed cold generation and held warm/recovery pins therefore require a
coherent aggregate budget too. Raising only the per-generation allowance may
still refuse the next allocation. Limits do not promise a complete graph fits;
there is no default increase, automatic eviction, adoption or budget recycling.

Only the original joined writer and successful complete inventory/currentness
and pins can supply warm eligibility. Existing optional capacity fallback can
preserve clean cold compilation; it supplies no warm origin. A selected required
root-query tier must still refuse when that prerequisite is absent. This normal
host option is not a checkpoint waiver or a promise of successful cold/Ready,
warm response, sustained updates or recovery. Exact artifact and original
application qualification remain separate.

When the actual native cold compiler completed through its optional capacity
fallback, requesting the mandatory warm tier returns the closed
LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED code before opening any warm
compiler. Only that exact source-issued cold root receives this reason;
copies or diagnostic DTOs remain ordinary unissued origins. This makes the
required warm refusal explicit while preserving clean cold lowering. It does
not automatically start a cold-only application or silently weaken the selected
tier, and no normal successful startup is inferred from this source control.
