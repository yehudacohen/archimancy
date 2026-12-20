# Local runtime preflight isolation prototype

## Normal batch rotation: Source successor, not yet qualified

The normal API dispatcher plans up to the existing 128 members/2 MiB per
descriptor batch. It keeps each parser child within the existing ten-minute
wall budget. After a successful member, if the remaining wall budget cannot
fit the next member's full host-policy timeout, the parent sends an exact
nonce/binding/index-bound finish message instead of advancing. Only after that
child and its recorded group join does the parent submit the untouched tail
to another original parser child. Completed members are not retried.

The whole dispatcher returns only after every original member passed. A parser,
protocol, send, timeout or custody failure still stops the operation; a completed
prefix is internal progress, not a partial execution receipt or a fallback. The
strict qualification batch retains its original whole-batch timeout behavior.
Policies longer than the child wall retain the existing serial owner. Integrity
barriers, descriptor bounds, heap policy, lexical-cache bound, resolver checks,
parent-death watchdog and retirement logic remain unchanged.

Reservation and the first member still use the original deadline, including
queue/startup time. Rotation does not extend an already running member, renew an
expired scope or retry after a timeout. Each new segment has its own original
bounded queue/processing/retirement path; there is no new whole-application wall
budget or promise that queuing cannot exhaust a scope.

Both normal and strict batch transport now wait for every actual parent send
callback before accepting results. A delayed earlier advance cannot acknowledge
a later finish or arm another member's timeout. A valid early reply remains
within its original member deadline until the outbound acknowledgment arrives.
The child likewise waits for its reply send to complete and
return without throwing, as well as receiving the bound parent decision, before
starting another member. These callback barriers are Source preparation; their
authored delayed-acknowledgment/failure controls remain unexecuted.

This reuses loaded parsers and their existing process-local positive lexical
checks. It does not persist proofs across children, candidates or issuer close,
and does not cache mutable import resolution. Actual parser-child counts and
latency improvement require qualification and measurement. The previously
published mutable-state candidate does not contain this Source successor.

## Earlier isolated-parser implementation

Native API compilation and cache revalidation now activate this isolated scope.
Other compiler/CLI callers retain their existing in-process validation path.
The parser core is an unchanged extraction of the released validator; it parses,
hashes and resolves files without importing or evaluating application modules.

The candidate scope runs one member in a fresh Node process and globally
serializes those scopes. Each IPC request/reply carries a fresh nonce and a hash
of the immutable, closed file descriptor. A successful parser reply does not
grant deployment authority. The owning parent accepts it only before its
monotonic deadline, then joins process close and confirms absence of the owned
process group, including the esbuild helper. TERM is followed by KILL only for
that owned group; uncertain retirement poisons the scope instead of allowing
overlap. Parent disconnect also starts child-side group retirement.

The native defaults are 60 seconds and 2048 MiB of V8 old space per member.
They are host resource policy, not
application capacity or a consumer artifact allowance. The heap flag does not
bound total RSS, esbuild native memory, filesystem cache or the admitting
parent's other work. The deadline checks run on the parent event loop; they
reject late results, but cannot schedule retirement while that loop is blocked.
The internal host policy is copied before queuing. It is never supplied by an
HTTP request or selected application plan. There is no in-process fallback.

The native parser scope supports Node 22 or later on macOS/Linux only. Bun and
Windows refuse with a named unsupported-runtime code before native compilation
creates output. There is no unbounded fallback. This is a scoped compatibility
limit; existing CLI compilation outside this API scope remains unchanged.
The child uses the current Node executable, a fixed private supplier entry,
its own heap flag and a minimal environment. It inherits no NODE_OPTIONS,
NODE_PATH, execArgv loader hooks or application configuration environment.

Source inspection found serial validation, a second parser pass on fresh issuer
revalidation, and metadata retained by an unconsumed captured-validation map
after some failed compilations. That map stores descriptors, not source buffers
or syntax trees. The earlier baseline had no corresponding validator. These
facts do not attribute an original admission heap abort. The pinned generated-source corpus has85 files/902MB. Both released validators
passed serially under the default Node heap with roughly3GiB NodeRSS; the
isolated2GiB-old-space scope passed85/85 with driverRSS under50MiB and
confirmed group retirement. This proves parser-driver memory separation, not
a full original admission OOM reproduction or a CPU speedup. Increasing the parent's heap is a measurement aid, not this fix.

Captured validation metadata now has a separate compilation-owned async scope.
It closes and clears on success or failure, and closed descendant contexts
cannot publish new handoff entries. Successful workloads still retain the
complete descriptor inventory for integrity and resolver revalidation. This
metadata cleanup is independently qualified; it is not OOM attribution.

Launch comparison proofs now read and inspect one artifact at a time. This
bounds concurrent source-buffer acquisition; it does not isolate that
location-independence parser or establish the original heap cause. Nominal
proof issuance, result order and integrity checks remain unchanged.
