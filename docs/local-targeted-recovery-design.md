# Targeted recovery of an owned Local process

Status: deferred design item, 2026-10-15. No implementation or behavior change.
Item: `S1-TARGETED-OWNED-PROCESS-RECOVERY`.

The summary-validation development release and its matching-artifact requirement
come first. The approved M2 same-location generation custody and proof remain the
next implementation priority. This item follows that boundary; it does not change
stage-6 acceptance or schedule a new original run.

## Measured cost and existing mechanism

A qualified single-host termination took about 384 seconds to observe replacement
and Ready. Sample-derived phase estimates put approximately 263 seconds in
`recovery-apply`, 48 seconds in `application-apply`, and 26 seconds in final
readiness. These are wall-time phase estimates, not per-resource CPU attribution.

The current recovery path increments one `reconciliationGeneration`. That value
enters every compiled process's dependency values. The owning Alchemy root then
runs a complete `stack.apply(declare(workloads))`, followed later by a second
complete apply. Thus a single failed process can invalidate otherwise unchanged
process configurations. It is not a targeted restart contract.

Source anchors: `packages/deployment-alchemy/src/local-postgres-fenced-execution.ts`
(reconcile and declare), `packages/deployment-alchemy/src/application-process-resource.ts`
(applicationProcessesFromCompiledRuntime), and
`packages/server/src/local-native-execution-dispatch.ts` (owned liveness/reconcile).

The two apply phases have bootstrap/connection ordering responsibilities. Do not
remove one merely because it is expensive. The retained observations do not prove
which individual provider, process retirement, start, SQL check or lock caused the
263-second span.

## First scope: skip unchanged processes through the existing root

Start with one definitely exited, compiler-issued process in the same still-owned
API lifetime. The controller must bind its closed trigger to the exact current
node/PID/generation and original lease. A caller-selected PID, node name, HTTP
request field or stale diagnostic is not a recovery grant. A late or unavailable
probe must retain the existing confirmation policy; it does not prove a dead node.

Reuse the complete selected program and Alchemy lifecycle. Replace the global
restart generation with an owner-bound per-process invalidation only where the
current complete-generation and retained-provider proofs permit it. Unchanged
processes keep their source path, working directory, configuration and endpoint.
Existing dependencies already use health URLs rather than replacement PIDs, so
an unchanged endpoint need not invalidate every caller.

The initial design still evaluates the complete root. It aims to skip unchanged
resource effects and child restarts; it does not promise to eliminate full-root
diff cost. Preserve current provider and framework ordering until a separate
proof permits omitting those effects. No second supervisor, resource graph,
watcher lease, direct process respawn loop or Docker cleanup route is introduced.

Keep the existing broader recovery path for a changed/stopped provider, uncertain
or multiple frontiers, affected connection sessions, incomplete generations, and
unsupported dependency shapes. No retained-state adoption, forced retirement,
new epoch acquisition, default credential, source-update widening or deletion
permission follows from this optimization. Deadline/close cancellation must join
owning effects and retain custody when terminalization remains incomplete.

## Qualification gates

- Real Alchemy/SQLite/child fixture: kill one issued HTTP process, observe its
  replacement and changed birth timestamp; two healthy siblings keep both PID and
  birth timestamp, configuration, listener and public responses.
- Prove no provider restart/delete call and no unrelated process stop/start for
  the narrow case. Complete-root declaration/evaluation is not itself a failure.
- A foreign/reused PID, stale target, changed source/private inputs, lease loss,
  close during repair and incomplete generation refuse or take the existing
  broader path with current authority; they never silently gain a narrow target.
- Dependency callers, worker/gateway pairs and provider failure cases retain
  readiness/connection ordering. A replacement may not reuse a stale Ready receipt.
- Preserve pending/confirmed readiness semantics and bounded attempt diagnostics.
  Record selected target class, attempt, elapsed phases, resources evaluated vs
  changed, child identity pairs and joined close without credential values.
- Causal controls: restore global generation invalidation (sibling continuity
  must fail), disable target currentness (stale/foreign negative must fail), and
  change the dependency endpoint (affected caller must no longer be credited as
  unchanged).
- After exact-head and packed neutral gates, qualify one original same-lifetime
  recovery and public readback. Compare phase timing; make no advance performance
  promise from a fixture or source diff alone.

## First estimate and acceptance

Narrow process-only skip-unchanged prototype: 4-8 engineering hours. Authority,
real-child/provider-effect negatives, exact-head gates and frozen review: another
4-8 hours. Allow 1-2 engineering days before an original qualification window,
conditional on the existing root diff and cancellation seams supporting the
scope. Native/original execution and host availability are additional wall time.

Broader provider/connection-aware targeted repair is a later 2-4 engineering-day
estimate plus proof, not bundled into the narrow estimate. First inspect existing
Alchemy dependency/diff behavior and measure evaluated/changed resource counts;
if evaluation dominates, propose a separate measured root-application optimization.

Acceptance is unchanged siblings plus valid target recovery, authority and joined
teardown. A shorter total time is measured evidence, not permission to weaken
currentness, readiness, retained data custody or the source-update contract.
