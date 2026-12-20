# Compiler emission failure diagnostics

The compiler retains a closed diagnostic when its artifact-emission callback
throws: the first observed phase for that error object within the callback, a
fixed category, and a fixed check. An unwrapped statement uses `artifact-emission`; an unclassified cause
uses `unknown` category and check. These values describe where a failure was
observed, not its unique cause or execution eligibility.

Each artifact Result callback owns its phase scope. Nested, concurrent and
subsequent compilations cannot borrow attribution from a reused Error object.
The scope seals when that callback finishes; detached late work cannot modify
its diagnostic. Primitive throws do not receive object identity attribution.
Within one callback, rethrowing the same Error after handling it retains its
first recorded phase; an equal-message new Error has a separate identity. This
is an observed diagnostic frontier, not a claim about the unique final cause.

Only the exact compiler-issued Result error can supply the new diagnostic to
the emission bridge. The bridge emits a generic failure and closed DATA. The
private child protocol validates that DATA against its fixed vocabulary, refusal
code, nonce and request binding before the parent retains it after joined child
retirement. Copying Result data cannot issue a new producer identity. The
existing exact execution-file diagnostic grammar remains compatible.

The added projection contains no raw message, stack, cause, path, source or
configuration value. Existing ordinary public Result messages remain readable
for native Errors with own string message data; accessors, proxies and other
throws use the fixed fallback. The maintained passive tracer can retain the
closed field. CLI message-only output and aggregate summaries are not promised
to preserve it automatically.

This is diagnostic transport only. It does not change compiler admission,
currentness, full proofs, credentials, runtime selection, budgets, readiness,
process retirement or resource authority. Ordinary round-trip controls do not
prove the separately gated real compiler child, installed artifacts or a serving
journey. Those require their own exact qualification.

The neutral real-process test facade records each original child identity before
later fixture work and records its actual close event. Fixture deletion requires
that close plus separate original PID and process-group absence checks for every
created child. Missing identities, unavailable probes and incomplete retirement
retain the fixture. The inert cleanup controls launch no process; execution of
the separately claimed real-child case remains a distinct qualification step.

Reactive emission also retains a fixed substage when an unclassified error object
passes through planning, gateways, projections, search projections, stream
processors, schedule control or finalization. The closed `emission-boundary`
category describes that observed substage; it does not identify a unique cause.
Execution-file issuer checks retain their more specific existing category. No
exception text, paths, graph names, source values or nested causes enter IPC.

The execution-file check vocabulary is frozen at runtime. Both the closed
emission DATA decoder and the legacy execution-finalization string decoder use
the defining module's fixed lookup. Replacing an exported collection in a loader
facade cannot introduce a new accepted label. All existing checks and exact
legacy grammar remain unchanged; these labels confer no verifier identity.

Stream-processor emission additionally distinguishes layout selection, semantic
contracts, callback-module writes, generated runtime source, runtime environment
contract, batch work and final artifact work. These fixed labels wrap the actual
existing operations in their original order. A narrower same-object observation
wins over the outer stream-processor label; verifier-issued execution-file checks
remain more specific. A substage is an observed frontier, not an input identity,
exception message, unique cause or successful preceding/currentness proof.
