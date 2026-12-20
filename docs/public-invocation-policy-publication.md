# Private canonical public-invocation policy publication

Status: unqualified Source with a compiler-private selected policy projection
and bridge through the existing authority repository. The writer itself has no
package-root export or selected public runtime factory. Public HTTP/native
execution remains unsupported; principal-required mutation and query-only
anonymous denials remain. Source presence is not actual deployment authority.

`PostgresPublicInvocationPolicyPublisher` is the private canonical-store write
half of the existing private public-invocation reader. Its reader and writer share the same closed compiled-policy decoder, and the
authority repository and writer share the existing canonical revision SQL. Its construction binding
must eventually come from the genuine compiled and selected deployment policy.
A parsed policy, matching digest, test fixture or caller-supplied previous digest
is not compiler provenance, a principal, a grant or publication authority.

The writer accepts only the exact bound application/catalog/content identity.
It opens its own outer transaction, takes the existing catalog lock followed by
the authority lock, and validates the actual single active catalog and eligible
public HTTP POST operation under those locks. All catalog and policy queries use
that transaction. There is no network callback, extra schema or alternate store.
Nested publication on the same writer refuses before another transaction opens.

Initial publication inserts only the fixed policy record kind. Repeating the
same exact content is idempotent, including after response loss, and does not
advance the authority revision. Replacing different content requires the exact
previous policy digest and a whole-document compare-and-swap. It fails closed
on a malformed predecessor. A changed or explicitly disabled policy advances
the existing canonical authority revision in the same transaction. Original
invocation rows, other record kinds and grants are never overwritten or removed.
Publication resolves only after the owning transaction resolves; a rollback or
uncertain commit remains a failure. This is not a cross-database commit claim.

The private policy decoder now requires the complete declaration contract: fixed
browser transport/credential/result/effect semantics, operation and application
request/window/concurrency budgets, retained-original capacity/retention, and
public result bytes. All dimensions are mandatory and finite, and retention
cannot be shorter than invocation lifetime. They are part of the exact canonical
content digest, published document, and current-policy reader projection. There
are no lifetime-only legacy defaults. These are DATA bounds, not implemented
atomic counters, concurrency reservations, retention eviction, terminal result
storage or enforcement. Runtime selection remains unsupported until those
connected native contracts and genuine producer/configuration binding exist.

An active private invocation also retains its whole validated current policy.
Changing a budget or semantic field without changing textual revisions still
retires that frame on reproof; restoring it cannot resurrect the same frame.
Canonical policy replacement continues to require CAS and advances authority
revision without deleting or renaming original invocation records.

The private policy decoder fixes the exact bounded record shape, canonical
content hash, textual operation coordinates, finite lifetime, and HTTPS or
explicit loopback origin. A disabled record is valid revocation DATA; the
admission reader continues to refuse disabled policies. Stable original
invocation identity does not include policy versions, and publication cannot
reset original records to admit repeated effects.

Focused regression source uses controlled in-memory PGlite and the real schema,
catalog manager, publisher and private owner/reader. It covers content and
catalog mismatch, actual parameterized SQL and lock order, restart idempotence,
previous-content CAS, preserved original rows, disable, corrupt predecessor,
commit delay/failure and reentrant refusal. Test policy bytes are fixtures, not
genuine selected compiler output. Execution evidence is tracked separately;
source presence is not a test pass, network PostgreSQL/replica-lock proof, public
route qualification, native effect or consumer acceptance.

The declaration/compiler and genuine selected-profile projection are now present
as unqualified Source. Still owned and unimplemented/unselected: actual runtime
factory/SQL binding, atomic admission budgets, native transaction/history/terminal
result composition, supported HTTP dispatch and original consumer qualification.
None may be substituted with a literal policy, fabricated identity or hash-as-grant.
See [the proposed connected contract](design-public-browser-mutation-admission.md).


## Private atomic policy-set publication

The private writer also accepts an exact captured set binding and a closed,
hash-bound set document. This is not a genuine compiler producer, public factory,
registry or publication permission. A single-record binding cannot call the set
method, and a set binding cannot call the single method. Own data descriptors
are captured before driver awaits; proxy/accessor/inherited/ambiguous bindings
refuse. Policy-set members, application/catalog bindings and every member's
complete policy content are authenticated together. Canonical member ordering
uses code-unit comparison, independent of locale. The manifest is bounded to
256 members / 2MiB; previous-digest DATA is separately bounded and cannot name
an operation outside that exact set. Contradictory enabled incoming application
budgets refuse during decode, before any driver transaction starts.

Both methods reuse the same existing outer begin, catalog-then-authority locks,
parameterized SQL, full-document CAS and fixed record kind. All requested
members must match the actual one active catalog. The resulting enabled policies
for that catalog must agree on the entire application-wide request/window/
concurrency budget. A partial or single-record change cannot silently widen or
split it; a coherent set may change all affected members atomically. Before and
after writes, the writer reads at most257 policy rows and refuses above256.
The post-write observation must equal the entire coherent prospective map,
including untargeted/historical member count and full-content digests. A valid
but unexpected untargeted change therefore cannot be silently committed merely
because its application budget still agrees. This
is a finite private publication envelope, not automatic collection or a promise
that more retained policies can be accepted. It never evicts history to fit.

Every changed existing member needs its exact previous digest. A stale later
member or post-write content/coherence loss fails the whole owning transaction,
including earlier writes. One successful changed set advances authority revision
once; an identical set is idempotent. The return still awaits actual outer commit.
A set is the exact requested update membership, not an implicit replacement of
all application policy records. Untargeted, disabled and historical rows and all
original invocation records stay in the canonical store. Omission is not
revocation. Historical/disabled rows cannot supply active-catalog budget or
invocation authority; the existing reader still checks current catalog/version.
No policy-set registry/table, second DB, raw tenant-SQL bridge or network callback
is introduced.

Additional controlled-memory SQL regression Source covers exact set/mode/binding,
initial atomic publication, one revision, idempotence, conflicting single/set
budgets, later-member CAS rollback, changed untargeted budgets and targeted
content after writes, real outer-commit failure and cross-method reentry. These
cases are authored and UNRUN. The prior9d131-case qualification also remains
UNRUN after a busy75 claim refusal; neither static Source nor old passes may be
promoted to current execution. Source/artifact/consumer outcomes stay separate.

Current Source carries genuine declaration/discovery, selected profile/nonsecret
configuration, actual catalog and discriminated handler-context policy intent.
Explicit public POST catalog entries retain admission/execution/pre-commit checks;
ordinary HTTP entries remain distinct. This is not a deployed public runtime or
native grant. Actual factory/SQL binding, atomic native quota/effect/history/terminal
integration, HTTP execution and qualification remain open. Existing identity/query/
native denials remain.


## Explicit native-child policy currentness

Typed public declarations may explicitly select actual existing application
permission bindings; the compiler requires their exact manifest definitions and
captured native-command closure. Bounded child operation/version, actual operation
scope, typed permission scope and manifest revision become part of this same
canonical policy/digest. A dependency or ordinary public classification alone is
insufficient. A private, closed codec retains only supported input/target scope
DATA; it does not evaluate or grant those scopes.

Publication and current reads both reprove exact current application-owned
permission rows under the same original catalog/authority locks. Missing,
retired, foreign/runtime-owned, changed catalog/manifest/scope/use/transport or
grantable definitions refuse before publication/admission. Existing canonical
permission reconciliation must precede publishing a policy that references it;
this writer does not create or change those permission rows. The complete set/CAS,
budget coherence, revision, original retention and real outer commit contract
remain. No new schema, role, principal, registry or second writer is introduced.

No child-execution selector is added. Both operation and permission scopes,
genuine selected same-SQL/model/clock/delivery ownership and current purpose must
be enforced by the future native executor; all existing execution guards stay
closed. New child controls, including real controlled SQL permission withdrawal
and caught-validation rollback, are authored UNRUN. No provider/replica, native,
HTTP, consumer or release qualification follows from this Source description.


## Capacity-row initialization successor (unqualified Source)

The original catalog→authority-locked publication transaction also prepares
private stable application/operation capacity rows in the existing authority
record store. A genuinely fresh namespace may initialize empty DATA. Existing
policy or original history with missing retained counters refuses and requires a
separate explicit migration; publication cannot zero-reset it. All reads and
validation precede initialization writes, which roll back if any later policy
CAS, coherence/revision check or actual commit fails. Re-publishing or changing
policy/window/catalog content preserves existing counter bytes. Activity charges
do not bump the policy/authority revision or write permission/policy records.

New controlled SQL controls are authored UNRUN. The charge is committed-request
history, not complete concurrency, failed-attempt or ingress admission. No public
writer/factory, migration/cleanup permission or runtime selection is added. See
[the transaction limits](public-native-provisional-transaction-composition.md#stable-committed-request-history--unqualified-source-successor).
