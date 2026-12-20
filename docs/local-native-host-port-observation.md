# Fresh local host-port observation

Selected physical PostgreSQL, event-log and object-store resources declare loopback bindings. The provider observer derives
the numeric ports from the selected compiler-issued cohort and assigned workload
listeners. It does not accept replacement ports or process ownership from requests.

The read-only lsof probe requests numeric process/file/protocol/address/state
fields. A match on a remote port does not own that local binding. A connection on
a different non-loopback local address also does not own the selected loopback
binding. Untyped workload listeners and workflow ports use the default host-wide
check, which retains every local TCP endpoint at the selected port. If roles
overlap, the host-wide rule wins. This binding class is derived only from the
existing selected physical contract, never from a caller override.

For explicit loopback bindings, the observer retains every selected local LISTEN socket as a conservative
conflict, including listeners on other local interfaces, plus any-state
loopback/wildcard occupancy. IPv4 loopback covers 127/8; IPv6 loopback, wildcard and
mapped IPv4 loopback are covered. It does not merely filter to LISTEN sockets.

Output must be complete, bounded and parseable. Missing/duplicate fields, unknown
states, unresolved addresses, scoped-address forms, stderr diagnostics, timeouts
and abnormal command results fail closed. Only the existing completely silent
exit-one no-match result with killed:false and signal:null proves an empty
selection. Numeric exit one combined with timeout/kill/signal/abort or missing
completion fields remains unknown. The same original execFile child is checked
after both successful and failed completion: actual killed/signal/exit properties
and the post-await monotonic ten-second bound must agree. A deadline-fired child
exiting zero cannot supply accepted output. No extra timer, signal or process is
added, and a stalled host event loop still has no hard latency guarantee. All socket rows are validated
before returning, including those after an already observed conflict.

This is a sampled observation rather than a port reservation or successful bind
proof. Another process can acquire a port after observation; normal owning startup,
readiness, currentness and failed-retirement contracts still apply. No existing
process is adopted, signalled, reassigned or cleaned up.

Ordinary synthetic-output and injected-probe controls are separate from a real
lsof compatibility check, exact packed artifact adoption, native Ready and consumer
qualification. The correction does not establish a unique cause for a historical
failure whose exact probe output was not retained.


Unavailable observations retain a closed `check` label that distinguishes missing
or inaccessible executables, bounded-output failure, deadline/completion refusal,
stderr, and parser validation. Labels do not include the executable path, raw
stdout/stderr, socket endpoints or arbitrary command-error text. A parser label
is retained only from the observer's own issued error; lookalike external error
messages remain `probe-failed`. These diagnostics do not change absence admission,
reserve a port or establish the cause of an earlier unobserved failure.


The probe applies `-FpfPnT` before `-Ts`. This ordering matters in Apple's
lsof implementation: selecting the `T` field enables all TCP information,
while the later `-Ts` resets that selection to connection state only. The
parser continues to refuse extra or duplicate TCP fields rather than silently
ignoring them. See the maintained upstream [option parser](https://github.com/apple-oss-distributions/lsof/blob/main/lsof/main.c)
and [TCP field selection](https://github.com/apple-oss-distributions/lsof/blob/main/lsof/store.c).
A source-supported ordering correction still requires the separate maintained
real-platform witness and exact artifact adoption; it does not establish an
unrecorded historical probe's unique cause or successful application startup.
