# Private provisional transaction composition — Source candidate

Status: unqualified, package-private Source; no public runtime/factory selected.
The accepted public declaration/compiler producer at `3dce0a1e` remains a historical
Source pin; later child-purpose and capacity descendants are separately identified.
The unchanged published consumer artifact is still separate.

The existing public repository and native callback executor each owned an outer
`begin`. Nesting them, finishing one before starting the other, or calling an
inner callback committed cannot provide the required atomic operation.

This Source slice separates inner bodies from commit ownership and adds a
private, explicitly provisional participant path. The canonical PostgreSQL
repository can use an already owned SQL transaction under its unchanged
catalog→authority locks, policy/original checks and sticky logical-query join.
Its original `transaction` method still owns a real outer begin and commit.
`withinProvisionalTransaction` NEVER begins or claims to commit. Its result is
always `pending-commit` for new work. The provisional invocation owner reads the
stable original coordinate BEFORE current write policy and refuses EVERY retained
original before its callback, including changed input or a withdrawn write policy.
That refusal is not result read or proof of prior success/failure. A nominal active
repository-bound frame lets the private invocation owner use the same canonical
transaction; copied, foreign, completed and out-of-scope frames cannot restore
it. Accepted detached work is registered before dispatch and joined; caught or
ignored accepted failure defeats clean participant completion.

The native managed body now owns private framework-participant lifetime around
its existing handler context. Its participant gets the exact SQL object from the
current native frame, not an HTTP context/DTO/caller-selected connection. Work is
registered before dispatch, bounded to256 pending operations, joined before
outbox/recording-clock preparation and actual outer SQL commit, and retains the
first accepted failure even when a handler catches it. SAME-SQL borrowed bodies
use this exact registration/256-pending/join queue before their work begins; an
ignored borrowed body cannot outlive parent settlement. The tracked promise is
returned directly, avoiding an unobserved async wrapper on the borrowed path.
Late work cannot dispatch. Capacity bounds do not bound a hung callback or
driver; these joins do not add cancellation, an independent timeout or a new
watchdog. The original real owner deadline/custody contract remains required.
Existing native retry/database selection, protected recording clock, declared
model participants, managed effect/outbox code and public-carrier refusals remain.
That preserves existing behavior; it does not approve its retry policy for future
public writes or an unknown commit. The public owner must read the original
terminal/uncertainty before any redispatch and refuse an unproved effect retry.
Independent SQL entries are not promoted to one cross-database transaction.

A genuine native adapter must register the whole provisional canonical body as a
native participant, retaining the actual same SQL identity. The private borrowed
repository method alone does not prove a selected deployment, pool/authority
identity, protected clock, child admission or final commit. No application API
exports these private participant tools, raw SQL, a fabricated principal or a
literal true policy. Current public HTTP/direct/native execution still refuses.
The framework's internal SQL adapter capability is not public business context.

Inner results remain internal provisional values. There is deliberately no
`recorded` encoder or committed-result conversion here. The legacy full-owner
receipt propagation mode remains unchanged and is NOT business redispatch
permission. The new provisional mode admits only an absent original and fails
closed for retained requests; it does not fabricate a terminal result reader.
An actual public factory still needs the distinct current result-read policy and
must read the original terminal/uncertainty before staging any retry. Only the genuine original
outer owner may report success after its actual business/original/terminal-result
commit; response loss must read the original separately before any redispatch.
Clock/scope/models must come from the actual protected native context. The public
HTTP context supplies none of those. Private operator audit and separate rights
stores are not public result readers and are not silently enlisted.

Still required before runtime selection: genuine selected SQL/profile binding,
trusted authority admission time, explicit independent child public-purpose
eligibility, atomic operation/application quota+concurrency/lifetime, bounded
original terminal/uncertainty/result journal and separate current public result
read policy, credential no-downgrade/browser-origin transport, and real business
commit/response/restart qualification. Neither a private frame nor pending value
satisfies any omitted obligation. Business pending data is not public output.

New tests are authored UNRUN: private lifetime/late/overflow/caught-error cases,
and controlled in-process PostgreSQL same-SQL original+business commit/rollback,
outer failure, detached join and nominal-frame refusal. These are component
fixtures, not a genuine selected native model/clock/provider/public deployment or
public receipt. No SDK/native/SQL/test execution occurred while authoring Source;
only separately recorded syntax parsing is possible without qualification. All
heavy checks still require actual resource admission and an own canonical claim.


## Complete successor disposition

Accept independent Source finding F1/P2 from the frozen795a predecessor: its
same-SQL borrowed branch did not register in the original finite pending queue.
The whole successor puts BOTH borrowed bodies and ordinary framework participants
through one pre-dispatch queue, first-cause latch and owner join. Nullish causes
retain identity; same-SQL saturation is shared; late denial cannot dispatch or
reopen a completed scope. Original SQL ownership and independent-SQL semantics
remain. New gated ignored/detached/caught/synchronous/late/shared-cap controls are
authored UNRUN. The original795a freeze and CHANGES_REQUESTED report remain intact.
The same successor also refuses every retained provisional original before write
policy/callback, without inventing a public result reader or new key. No public
runtime/native factory, authority clock, quota, child grant or effect is selected.

Gated controls race entry against the owning completion so an unexpected early
SQL/owner failure remains its actual cause instead of disappearing behind a test
timeout. Test-only cleanup retains its own observation of ignored borrowed work;
that does not join it in the simulated parent. These controls remain UNRUN.


## Canonical admission time — separate Source successor, unqualified

Provisional owner issuance/reproof now requires the canonical transaction's
private admission-time reader. The repository runs one fixed
`clock_timestamp()` SQL scalar after the existing catalog/authority locks, with
its original logical/driver registration, current-frame checks, sticky failure
and retirement join. Transaction-start `now()` would ignore time spent waiting
for locks; request timestamps and injected host callbacks are not substitutes.
The strict text-scalar decoder rejects missing/extra rows, getters, inherited
fields, coercions and unsafe integer rounding. Admission also refuses backwards
time and expiry, and close cannot revive an accepted blocked read. Original
observation-required still precedes policy/time for every retained original.

The optional reader in the private legacy repository interface preserves its
unselected full-owner propagation/testing seam. Only that old path keeps the
constructor host clock; the provisional path has NO fallback when its canonical
reader is absent or fails. This is an admission/expiry observation, NOT the
protected native model business recording clock. Its number alone grants no
selected SQL/profile, native scope, participant, child or effect authority. The
existing native recording clock and model-decision frontier are unchanged.

Decoder, inert nominal owner/repository and actual controlled in-process SQL
clock controls are authored UNRUN. No real native/profile/deployment/public
assembler or runtime selector is supplied. Existing original terminal/result
read, quota/concurrency/lifetime, same-authority business/terminal commit and
child-purpose obligations remain. Source history and prior failures are retained;
no test/type/lint/build/import/SQL/native qualification follows from this text.


## Explicit child-purpose contract Source

The existing typed permission DSL now supplies explicit native-child intent for
`postPublic` through `nativePermissions`. Nominal authoring objects survive
private route replay; only bounded IDs enter graph DATA. The compiler matches
those IDs to the actual authority manifest, child operation/version/scopes and
captured command/model closure. It refuses missing/unused/copied/ambiguous
permissions, unrelated authority families, raw native edits/private scoped
models and cross-database graphs. This does not imply full native/model purpose
support: the first subset is deliberately limited to captured model-command
handles and their primary same-SQL completion fact.

Existing canonical policy publication and current reads verify current exact
application-owned permission rows, catalog/manifest/content, invocation use and
retirement under the same locks. No role/principal or new policy store is
created. The private owner also refuses carrier construction to an undeclared
child, but a returned carrier is still DATA. Both operation and permission scopes
must be evaluated by the future genuine executor; no new runtime/native guard
is opened. Current SQL clock, nominal lifetime, original-before-policy refusal,
sticky failure/join and actual outer commit ownership remain unchanged.

All new child controls are authored UNRUN. Provider/SQL/deployment, scope
evaluation/child dispatch, budgets/concurrency/lifetime, original terminal/public
read and actual committed acknowledgement are still separate integration and
qualification obligations. Existing failed/accepted Source and frozen consumer
artifacts are preserved.


## Stable committed-request history — unqualified Source successor

The existing authority-record store now has private capacity DATA at stable
application and operation coordinates. Neither policy/catalog/manifest revision,
receipt, declared window nor wire version enters those keys. The original policy
publisher holds catalog then application authority locks and initializes counters
only for a proved fresh namespace, in the same transaction as policy publication.
An existing policy/original with a missing counter refuses; retained migration is
not implemented by substituting an empty state. Re-publication, disable and later
window/cap changes preserve stored history, originals and tombstones.

Every canonical new original, including the private legacy receipt path, obtains
SQL time and computes BOTH current operation/application charges before either
write. Whole-document CAS and the original application lock protect those rows.
Both writes and the original/business work belong to the same real outer SQL
commit. A logical validation, second CAS, expiry/currentness or commit failure
must roll back the entire prefix even if a handler catches the inner failure.
Retained provisional originals are still observed before write policy, clock or
charge; they never consume another charge or recreate business work. Registration
before the first await limits a provisional repository frame to one new original.
That local restriction does not prove global concurrency across repository owners.

The bounded closed state retains up to the largest supported 24-hour window,
even if the current policy uses a shorter window. Equal millisecond charges
aggregate; backwards authority time refuses; exact-window-boundary activity ages
out. The envelope is 16,384 buckets and 256 KiB per row, with at most one million
requests per declared window. These independent maxima need not fit together.
Capacity exhaustion refuses instead of evicting live history. Only rate buckets
older than the maximum horizon can be pruned; no original/result/tombstone is
collected. No timer, independent transaction, active reservation or release-on-
client-timeout is introduced.

These are **committed-request** counters: a failed outer transaction spends no
durable charge. If declared rejection should count, the eventual owning terminal
journal must commit that rejection. Full failed-attempt/ingress abuse protection
and the declared maximumConcurrent admission contract are NOT implemented here.
The existing SQL lock serializes its actual owning transactions; it is not proof
of bounded waiting, hung-driver handling or all logical/cross-repository roots.
No public factory, scope executor, terminal/public reader, retry permission,
credential/origin path or native guard is enabled. Pending remains provisional.

Pure state/SQL-double controls and real controlled PGlite publication plus
original/business/counter commit, rollback, caught second-CAS failure, exhaustion,
retained-original and same-frame-second-original controls are authored UNRUN.
The controlled fixture is not a deployed PostgreSQL lock/replica/native authority
qualification. Narrow actual static lint/syntax evidence is reported separately.


## Two-scope DATA predicate — separate unselected Source successor

A private pure predicate now checks the already decoded restricted child
permission scope AND operation scope against explicit JSON facts. This is a
building block for a future owning executor, not an authorization decision,
current-policy proof or capability. There is no production caller or new export
at the public package surface. Supplying facts or a true result cannot create a
native model, SQL/clock/delivery authority, invocation subject or command permit.

The owning runtime must eventually obtain exact current child policy itself and
bind its actual command input, selected model, target identity and current target
state. The DATA shape separates model/identity, target field values and input.
Compare/in field paths read target fields; their explicit references can read
input or target. Target expressions compare the declared model and identity.
An all expression supplies no independent proof that those facts belong to the
selected command. The future owner must establish that association separately
and may not accept caller-selected facts, child policy or a boolean DTO as proof.

Only the existing closed child scope subset is accepted. Own nested fields and
finite scalar values are read without coercion, getters, prototype fallback,
user callbacks, principal/trusted-context/resource/event/relationship access or
locale-dependent ordering. Missing/non-scalar/differently typed facts remain
unresolved; ne/not cannot turn them into a match. Logical composition uses
three-valued semantics: a proved alternative can satisfy or, all constraints
must be proved for and, and not preserves unresolved. Both child-operation and
permission scopes must independently match. False, zero and null remain real
scalar values. This deliberately conservative predicate does not claim all
possible scope equivalences or execute arbitrary policy code.

Inputs are fixed encoded DATA, not live objects: one existing closed child under
its 8 KiB limit, and a closed four-field fact record under 32 KiB, 1,024 nodes,
depth eight, 64 entries per object/array, 32 target identity fields and 4,096
characters per scalar string. Bounds are independent; all can refuse before
an all-policy match. The predicate has no effects, cache, store, frame/issuer or
reader grant. Current original/replay/transaction/clock/capacity and native
carrier guards remain byte-identical. New pure regression families are authored
UNRUN; narrow actual lint/syntax observations do not establish semantic execution
or any genuine native scope/consumer qualification.


The next connected owning boundary is specified in
[public native transaction frontiers](public-native-transaction-frontiers.md):
actual kernel-derived before/staged facts, one lock order covering normal
writers, and genuine original outer/journal settlement. It is an unimplemented
design, not a caller-provided authorizer or a new public runtime selection.
