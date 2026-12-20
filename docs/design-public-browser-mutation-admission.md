# Design: Explicit public browser mutation admission

**Status:** Owning contract with unqualified declaration/compiler Source candidate; unsupported at runtime.
**Scope:** One explicitly public, bounded browser mutation through the existing
application HTTP and canonical operation-authority pipeline. No new registrar,
identity adapter, profile selector or second application authority.
**Dependencies:** [operation admission](../packages/core/src/application-admission.ts),
[operation authority](../packages/core/src/application-operation-authority.ts),
[HTTP authoring](../packages/archimancy/src/application-http.ts), and
[identity and OAuth](rfp-v07-identity-and-oauth.md).

## Outcome and current behavior

An application can legitimately offer a narrowly bounded public write without
creating an account. That requires explicit operation authority and transport
protection. A public page, absent credentials, normalized Origin or an
application callback returning true does not supply either.

Today ordinary typed HTTP mutations require an admitted ApplicationPrincipal.
Anonymous admission is deliberately public-query-only, and durable command
context rejects anonymous query subjects. Identity pre-authentication flows may
perform only their identity transitions; signed webhooks require genuine provider
evidence. None is an anonymous application-write mechanism. Keep these denials.

This design is a response to a concrete request for the existing typed HTTP
transport, not a replacement for that transport. It selects the authority model
below. The Source candidate adds explicit declaration syntax and canonical policy
projection; it does not supply a qualified callable public runtime, grant a browser
token, change the v1 admission codec or enable a route. Runtime selection follows
only after the connected canonical admission obligations are implemented and reviewed.

## Explicit operation policy, without a fabricated identity

Introduce a distinct canonical public-invocation subject, not another identity
principal and not a widened anonymous-query subject. A current compiled operation
policy must explicitly allow this subject for one exact mutation. The subject has
no account, workspace, roles, permissions, service identity or identity-provider
receipt. An HTTP handler cannot construct or turn JSON into the nominal subject.

The canonical authority issues an invocation-bound receipt only after all
transport, current-policy and bounded-input checks succeed. Bind application,
operation ID/version, catalog and authority revisions, exact compiled policy
revision, admitted origin, input digest, original idempotency identity, issue time
and deadline. Purpose is invocation only. No result-reader, workflow, background
execution or subscription authority follows implicitly. A digest is a binding,
never a grant. Recheck current policy before a new effect.

The existing admission v1 and ApplicationPrincipal union cannot honestly encode
this subject. Implement a versioned, discriminated admission/receipt extension
through Core, authority persistence, handler context and native command handling.
Existing identity-required callbacks must never receive a missing principal cast
into their old context. Reject incompatible compiled artifacts and old codecs.
Do not add optional principal fields to v1 and hope downstream code distinguishes
them. Keep query-only anonymous admission and its receipt validation unchanged.

An explicitly public route may use only its compiled, admitted dependency closure.
Each nested managed mutation must independently permit this public invocation and
bind its originating operation/policy. Unrelated model, private read, generic
command, workflow and provider operations remain denied. Do not impersonate a
service to cross an existing command boundary. Until the connected native-command
extension is complete, compilation refuses such a dependency rather than running
a route with partially supported authority.

## Browser transport policy

Require explicit canonical allowed origins in host-owned selected configuration;
no wildcard, suffix match or request-selected authority. Validate deployment's
external origin from trusted hosting configuration, not an untrusted Host or
forwarded header. The profile remains the only assembly selector. Changing origin
policy changes the compiled/current policy identity.

Initial support is a strict same-origin JSON POST. Require one valid HTTP(S)
Origin equal to the selected external origin; reject absent, opaque null,
malformed or foreign Origin. Require Sec-Fetch-Site: same-origin and the fixed
non-simple framework browser-mutation header. Reject missing/contradictory Fetch
Metadata. Do not silently fall back to Referer, cookies or source address.
Browsers lacking this evidence use another explicitly supported transport; they
do not gain an exception in this path. HTTPS is required outside existing explicit
loopback development policy.

Do not allow credentialed or wildcard cross-origin access. Preflight cannot grant
an operation or consume its idempotency state; an actual request repeats all
checks. Reject incompatible content type and enforce existing streaming body,
input, output, request-time and concurrency bounds. No business effect may occur
on GET or OPTIONS. The same guards apply to the operation's runtime-protocol alias
and literal route; an alternate dispatcher cannot bypass them.

No browser bearer token, user identifier, session or cookie is invented here.
The authority is the explicit public-operation policy, not knowledge of a header
or Origin. Header/Origin/Fetch Metadata checks restrict browser cross-site use;
non-browser clients can forge them and remain an abuse threat. Do not describe
this as proof of human presence, browser identity or consent.

If credentials are present, do not discard them or downgrade rejected, expired,
revoked or unavailable authentication to public admission. Preserve the existing
provider's credential-recognition semantics; a provider failure remains failure.
For an explicitly declared public-purpose route, valid authenticated visitors
perform the same consented public effect as credential-absent visitors. Validate
recognized credentials through the genuine selected provider/canonical admission
first; invalid, expired, revoked or unavailable credentials never enter this
branch. Then issue the distinct scoped public-invocation subject from current
public-operation policy, not a service/account identity. Do not attach an account
or workspace to the public effect or silently reuse an identity-required handler.
Missing optional credential recognition makes this mode unsupported; it does not
justify a callback that invents absence. Handler context must discriminate this
purpose from ordinary authenticated admission. No consent means no mutation call.
Do not leak provider cookies, network evidence or authorization material into
handler input or observations.

## Abuse, capacity and lifetime

The current generated limiter keys by route and admitted principal in a
process-local Map. It is not a sufficient anonymous or multi-replica limiter.
Use the existing selected authority/storage lifecycle for bounded atomic public
operation admission counters; do not add a product-owned rate store or identity.
Admission policy declares finite per-operation/global request and concurrency
budgets, window, deadline, retained result bytes and replay retention. Missing
policy or capacity refuses before handler effects. No silent eviction of an
active reservation or replay record to admit more work.

A deployment may add a bounded, server-verified network/proof dimension through
its owning ingress policy. Never trust a client-supplied IP/forwarded header or
persist raw addresses by default. No new challenge service/provider is selected
by this design. Public route/global budgets are mandatory even without such an
additional dimension. Denial of service cannot be solved by CSRF checks.

The authority's clock determines admission and expiry. Cancellation or a client
timeout stops unstarted work where supported but does not prove rollback of an
already accepted mutation. Original error identity and owning resource settlement
remain. No public request extends its own lifetime or creates unbounded retries.

## Idempotency, result scope and native commit

Require the existing bounded original Idempotency-Key. The original write lookup
namespace is stable application + operation identity + original key. Policy,
operation version, admission/window identity and restart never create another
namespace for that original request. Bind the original input digest and first
accepted operation/policy revisions in its record; these are immutable evidence,
not coordinates for a second write. Same key with changed input is conflict.
A key is not secret and cannot be a private-result credential. Public invocation
responses and any replay result
must be explicitly public, bounded schema projections; a private read/result is
ineligible. Do not attach this authority to a private account or caller history.

Before any redispatch, look up the exact original terminal or uncertainty under
the owning transaction. Preserve original business identity and timestamp. A
current source/policy staging function cannot recover an old commit after its
source facts expire or policy is revoked: read the original committed result
through its separate current public read policy, or retain unavailable/unknown.
Never call the staging function again to reconstruct a response. Store/read
failure is not proof that the operation is absent.

Concurrent same-key/same-input admissions converge on one original operation.
Same-key/different-input is conflict. Policy changes, restart, time-window rollover
or expiry must not erase an uncertain or committed operation and execute it anew.
Keep an appropriate bounded tombstone/terminal identity for the declared retry
horizon; exhausting retention refuses. No new dispatch after policy revocation.
An already committed result is reported only under its distinct current public
result-read policy; revocation cannot be bypassed by the original write receipt.
An existing operator-only retained receipt/audit query must never be exposed as
that public projection. Key possession gives no history, private fields or record
CRUD. Keep original operation identity while projecting only the explicitly
public result allowed by current policy.

For the first supported native transaction path, reserve the original public
invocation and commit its journal/model effects plus terminal result in the same
owning selected transactional authority. Reuse managed command participants and
history, not a parallel HTTP receipt database. Refuse a graph that requires an
unproved cross-database transaction. Provider I/O and network callbacks must not
run while database locks are held. External effects need a separately designed
existing managed-execution/outbox contract and are outside this initial scope.

A staged or pending-commit return is never a recorded acknowledgement. On a lost
response, retain the exact original operation; the client may observe its bounded
public status/result under the supported contract but must not manufacture a new
key or replay an unknown effect. Successful HTTP completion follows actual commit,
not handler return, cancellation or a matching digest.

## Source implementation sequence and acceptance

1. Define the versioned canonical subject/receipt, current public-operation policy
   and native propagation; preserve exact identity-required/query-only inverses.
   No public HTTP selector is supported before this boundary exists.
2. Extend the existing HTTP route metadata, compiler and dispatcher together with
   origin/Fetch Metadata/non-simple-header checks on both route aliases. Bind all
   selected policy configuration before projection. No alternate router/kernel.
3. Wire atomic counters, original idempotency reservation and transaction/history
   through the selected authority's existing lifecycle and same-store transaction.
   Refuse unsupported providers, multi-authority graphs or missing budgets early.
4. Qualify neutral core/generated/native behavior, then a real consuming operation
   under its normal supported candidate/artifact/currentness/resource protocol.
   Existing cold/warm application priority is unchanged; no extra prerequisite is
   added to an unrelated application feedback run.

Required negative controls include absent/null/foreign/conflicting Origin,
same-site-but-cross-origin, missing/wrong Fetch Metadata/header, form content,
preflight/runtime-alias bypass, invalid credentials and provider outage, stale
policy/catalog, expired/copied/forged receipt, unauthorized dependency/identity
assumption, exhausted/concurrent/cross-replica budgets, concurrent duplicate,
changed-input replay, uncertain commit, response loss, restart/tombstone retention,
revocation, private-result leakage and cancellation during accepted work.

Counterexamples must fail with the authority or transport guard removed; body
validation alone is not an authorization test. Actual native commit/restart and
browser-origin qualification remain distinct from pure helpers and generated
source text inspection. No current test or runtime qualification is claimed here.

## Ownership and remaining work

Archimancy owns this missing generic contract and implementation; it is not blocked
by storage, a consumer-created principal, or another request to choose a transport.
A consumer owns its actual public operation, current business authority, declared
transaction participants, public result/consent semantics and exact adoption. Real
commercial/source rights do not come from this admission design.

The first implementation is a connected Core/authority/HTTP/native-command change,
not a small CSRF helper. Owner estimate: 12–20 engineering hours for coherent source
and focused controls, then actual compatible artifact/consumer qualification whose
elapsed time depends on available resources and real operation inputs. This is an
estimate, not a serving/release commitment or a new current blocking gate. Design
acceptance and necessary security review precede selection of new authorization
effects. Continue independent source work while those effects are unavailable.

## Versioned Source foundation, still unselected

Core now defines closed string-only v2 request/invocation/native-carrier DATA
through the existing admission module. This parser is not a nominal issuer or
permission. The v1 context and principal/query unions stay unchanged. Original
coordinates contain only application, stable operation and original key; policy,
credential, receipt, time-window and version identities cannot fork them.
The original-coordinate format is a retained identity, not a namespace to reset
with each receipt wire version. A later wire-format/storage migration must retain
original records and tombstones rather than redispatching old requests.

A package-private operations owner captures repository methods, binds request
bytes before awaits, retains the original stored receipt, rechecks current policy
and exact original data, and confines nominal handles to one active transaction
frame. Copies, foreign owners and completed frames do not pass its lookup.
Accepted work is registered before repository dispatch, so synchronous repository
reentry into close still joins the transaction promise. Closing before queued
dispatch rejects without entering the repository; dispatch failure remains a
failure of the invocation and its joined close.
Its repository remains an unselected dependency seam. The private PostgreSQL
backing below implements canonical reads/original inserts. Its existing canonical policy writer owns publication locks, full-map validation, CAS and authority revision changes. It still has no selected public production caller or actual native transaction composition. Inert tests are not genuine database authority or atomic commit proof. Its close joins accepted callbacks; it does not cancel or
independently time-bound a hung callback/store. Real owning deadlines remain.

A private native carrier propagates closed data only. All four existing native
write/failure/transaction/edit entries reject its presence before connection or
effect work. The old principal context cannot ignore or strip it. Future native
execution must restore genuine canonical authority and independently admit the
exact compiled child operation within the same reservation/effect/result
transaction. No versioned route selector is exposed before that integration.

The strict browser transport helper remains unselected as before. Atomic abuse
budgets, actual canonical policy-store binding, managed native execution, original
result/uncertainty handling and the distinct public read projection remain the
next connected implementation, with original application feedback still first
when real resource and input guards permit it.

## Private PostgreSQL backing, still unselected

The private repository reuses the existing operation-catalog and authority
repositories to acquire their catalog-then-authority transaction locks in one
new outer PostgreSQL `begin`. It never labels a borrowed `withinTransaction`
callback as commit. The callback result escapes only after the actual pool's
outer promise resolves. Nested repository transactions refuse. Captured callback
frames cannot query from another async context or after callback retirement.
Accepted logical store operations are registered before dispatch and include
post-query validation. Retirement first blocks new/late/foreign dispatch, then
joins logical operations and driver work. Rejected detached writes and caught
logical/driver failures prevent commit; a successful driver result alone cannot
commit a rejected write. No blanket extension of callback authority is added. Joining does
not cancel or independently time-bound a hung driver.

Policy is read from an explicit canonical v2 policy record in the existing
application authority store. The row must match the selected catalog revision
and digest, exact operation/version, a separately bound compiled per-operation policy digest,
and the current authority revision read under the same locks. Exactly one active
catalog and an eligible public POST operation are required. The actual closed row content is canonically hashed and compared with that
selected digest; copying or replacing the row's digest label cannot rebaseline it.
Public classification alone never supplies this policy. No request-provided policy callback, token,
principal or literal policy DTO replaces that canonical read.

The maintained Source now carries explicit `http.postPublic(...)` intent through the
existing typed HTTP registrar, callback instrumentation, graph replay/lowering and
operation catalog. Its distinct handler context has no principal, account/workspace
or workflow-result reader. This is declaration/compiler groundwork, not a supported
public runtime route: the HTTP emitter rejects it with
`HTTP_PUBLIC_INVOCATION_EXECUTION_UNSUPPORTED` before creating HTTP outputs.

The compiler captures only declared nonsecret origin references from the actual
host configuration while issuing the existing genuine selected assembly-profile
grant. `config.env.url('PUBLIC_ORIGIN')` is reused; no ambient environment, request
header, default, Secret or Kubernetes mapping is substituted. An origin must be
canonical HTTPS, or explicit loopback HTTP. The immutable selected snapshot binds
profile/digest, exact declaration digests and canonical origins. Unselected/copied
or changed graphs, altered selected provider bindings and stale declaration
snapshots cannot produce the policy projection.

The canonical producer derives operation/version/catalog coordinates from the
actual graph catalog and policy revision from the selected profile/configuration,
catalog and declaration content. The Operations DATA codec constructs and validates
the bounded complete set. These bytes are not admission rights. The private
compiler deployment bridge accepts only its exact in-process issued projection;
serialized/copied DATA cannot reconstruct that proof. Existing authority repository
publication delegates to `PostgresPublicInvocationPolicyPublisher.publishSet`:
no second SQL writer, new tables, lock regime or revision authority is introduced.
The writer still requires exactly one actual active catalog and uses its existing
full-map/application-budget checks, CAS and outer commit. Policy revisions do not
create new counter/original namespaces.

Pipeline projection and bundle metadata wiring are present in Source. Public
runtime emission remains refused, so no successful public runtime bundle,
deployment activation or consumer adoption is claimed. The real deployment still
must select genuine owning SQL and current policy bindings; atomic operation plus
application counters, concurrency/lifetime, original replay/result reader and
same-authority business/effect commit remain separate runtime obligations. No
principal injection or literal true authorization predicate supplies them. New
producer/repository/authoring controls are authored UNRUN under the current host
capacity block; no source types/build/native/serving qualification is inferred.

Original receipts use a distinct fixed record kind in the same application store
and the existing stable application/operation/key coordinate. Reads verify the
stored receipt's application and coordinate; insert conflict refuses without
replacement. Receipt activity does not bump policy revision and invalidate itself.
No original deletion, expiry reset or new policy/version namespace is added.
The repository has no public reader, budget, business-effect, managed participant,
terminal/uncertainty or native-command bridge. Those must share the genuinely
selected native transaction before any public mutation route is supported.
Existing shared tables must already be prepared by their normal owning lifecycle;
this component does not migrate or silently create another authority.


## Explicit typed native-child policy Source, still unselected

A public route may now declare `nativePermissions` using actual existing
`application.permission(name, Operation.all())` bindings, using the existing
typed operation selection. This reuses the authority DSL and captured
operation/scopes. It does not introduce a role, service principal, public
operation map, true authorization callback or alternate authority store. The
actual binding is retained nominally for authoring/replay; copies/serialized
objects refuse. Only bounded declaration IDs enter the graph. Missing intent
means no native-child purpose; public classification and a dependency alone do
not supply it.

After genuine profile/configuration and actual catalog proof, compilation
matches every selected declaration to the actual authority manifest and exact
captured command/model handler. No unused, missing, ambiguous or foreign
selection is admitted. Child version, current manifest revision, complete typed
permission scope and actual operation scope enter canonical policy content and
its revision/digest. The first subset accepts only declared model-command
children on one transactional provider with the existing closed structural and
runtime effect-enforcement contract. Raw `Model.edit`/native transaction metadata,
private scoped models, extra model/history/query/provider/workflow/object/job
access and arbitrary outbox/command effects remain unsupported. A compiler-owned
primary completion fact can remain in its same SQL outbox. This is a deliberate
bounded subset, not advice to rewrite a consumer's business kernel around it.

The same existing policy publisher and canonical reader recheck actual current
application-owned permission rows under the catalog/authority locks: exact
catalog/manifest/content, invocation use, nondelegable definition, no audiences
or unproved transport, and no retirement. No second writer/registry/schema is
introduced. Legacy policies without children retain their bytes and grant no
child purpose. New readers accept only bounded, closed native-child DATA;
unknown scopes or incompatible artifacts refuse rather than downgrade.

The private owner requires an explicit matching child policy after current
reproof even to produce carrier DATA. The carrier still cannot execute or
evaluate scopes. A future genuine native executor must independently enforce
BOTH permission and operation scopes against actual admitted input/target,
selected same SQL/model/clock/delivery authority and current public purpose.
All existing v2-native refusal guards and public HTTP emitter remain unchanged.
No pending result becomes recorded; quota/concurrency/lifetime, stable original
terminal/uncertainty/current public read and real outer-commit acknowledgement
remain required. New static, inert/current-row and controlled SQL controls are
authored UNRUN; no semantic/import/SQL/runtime or consumer qualification is
claimed. Framework policy artifacts are private deployment DATA, not browser
responses or public result projections.


### Current private capacity Source checkpoint

A separate unqualified successor now wires stable committed-request counters for
BOTH application and operation into canonical original insertion, under the
existing SQL lock/transaction and SQL-time contract. It retains the maximum
window history across policy changes, refuses missing retained state and rolls
back failed prefixes with business/original work. It does not implement complete
failed-attempt/ingress or maximumConcurrent protection, terminal/result handling
or public runtime selection. The design requirements above remain required;
see [exact capacity semantics and limits](public-native-provisional-transaction-composition.md#stable-committed-request-history--unqualified-source-successor).
