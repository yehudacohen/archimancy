# Native Local claim renewal during parent CPU work

The native API prewarms an internal Node Worker and its handle to the existing operational SQLite store before acquiring an operation claim. The main API remains the only acquirer, record writer and releaser. The Worker receives only the exact acquired identity, owner, token and epoch; it renews through the unchanged store predicate and checks currentness after each renewal. It never acquires a replacement claim, releases a claim, or commits application records.

The default TTL remains 30 seconds and the renewal interval remains one third of the selected TTL. Independent renewal can continue while synchronous compiler or route analysis blocks the parent event loop. An expired, superseded, mismatched or failed claim remains refused. This does not qualify crash adoption or stopped-root restart recovery.

Keeper startup has a 30-second bound before acquisition. Activation and explicit renewal checkpoints have a 5-second response bound. Graceful stop has a 5-second bound; its fallback joins Worker termination before the main store releases the epoch. Termination is awaited, not presented as a guaranteed wall-clock deadline. A forced or failed shutdown remains an error, with distinct primary, renewal, shutdown and release causes preserved.

Currentness diagnostics carry only a closed check/reason classification and numeric epoch, lease age, last-renew age, renewal duration and timer lateness. Worker stdout/stderr are discarded; identity keys, owner/token, SQLite paths and arbitrary driver text are not included in the keeper protocol. The Worker is an internal same-process mechanism, not a new security boundary.

The neutral emitted-Node/SQLite regression blocks the parent loop for 35 seconds with the default 30-second TTL and then checks currentness and a fenced commit. Separate controls prove expired and superseded claims cannot renew or commit, an active superseded keeper reports loss without clearing the successor, and an unresponsive stop is joined before failure is returned. This establishes the mechanism; it does not establish the cause of any original application's prior claim loss or prove its startup succeeds.

The keeper now also observes a private shared monotonic parent-progress stamp.
The parent updates it on a lightweight event-loop timer; an independent Worker
watchdog samples it even when an SQL renewal is awaiting completion. Default
host stall threshold is 1200s, allowing the 35s regression. Sampling is at most
1s (or one quarter of a shorter threshold), so this is a sustained-stall bound
with sampling/scheduling lag, not a real-time wall-clock guarantee. The lease
TTL remains 30s and expires after the last successful renewal as before.

A privileged internal keeper-construction policy may select a finite threshold
from 100ms through 1200s; it is captured as exactly one own enumerable data field
before Worker startup and cannot come from HTTP, app graphs, plans or env. The
public native controller continues to use the default. A maximum total claim
age is deliberately avoided: a responsive API may legitimately serve forever.
A CPU chunk exceeding the stall threshold must yield or move off that loop.

On sustained stall the Worker reports `check=parent-progress` and
`reason=parent-progress-stalled`, stops both timers and never resumes renewal.
It does not acquire/release/write records. The final in-flight renewal is still
joined and fenced; an already-running SQL call is not cancelled. Parent stop
clears its ticker before joining the Worker. Repeated/stopped activation is
refused before ticker creation. Progress is liveness telemetry, not a new
security boundary; the private stamp is never exposed to child workloads.

Accelerated real-Worker fixtures compare a responsive parent surviving multiple
stall thresholds with a blocked parent expiring and a successor remaining safe.
Those follow-up fixtures require the heavy-host window; the earlier default
35-second proof stays separate. Do not treat prepared test code as qualification.

The twenty-minute default supersedes the earlier two- and ten-minute policies.
A large Local admission has reported a 362-second sampled parent progress gap;
this policy gives more than three times that observed gap. The observation is
a lower bound while the original run continues, not a universal safe maximum.
The final campaign maximum must be checked again before successor release.
This finite host policy applies to any application graph; it does not grant
expired claims more time. Real Worker/SQLite, default-TTL burst and
restore-control qualification remain release gates.
