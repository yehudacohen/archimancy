# Public native transaction frontiers — owning integration design

Status: source-derived, unimplemented integration design over the private
committed-request and scope-DATA components. No supported public native route,
new authorizer, effect, retry, runtime selection or qualification is supplied.
Existing authenticated writers and all public-carrier denials remain unchanged.

## Reuse the real owners

The existing native command kernel owns the checked-out transaction, command and
target locks, actual row read, initializer, staged model value, recording-clock
frontier, inbox/results, transitions and outbox. The canonical authority facade
already has `withinTransaction(transaction, work)` with an exact nested-handle
check and catalog→application-authority locking. Reuse these owners. Do not join
an independently committed authority read to a later model transaction, expose
raw SQL to a public handler, or invent a principal/role/boolean permit.

Current source establishes two missing connected contracts, not a demonstrated
production deadlock: ordinary model execution locks its command/target/row before
calling transaction-bound pre-commit revalidation; the private public invocation
repository holds catalog→authority locks before entering its body. If those
paths share locks, composing them without reconciliation can introduce a cycle.
No new public path is currently selected, so this is a future composition risk.

## Implemented Source slice: existing scoped facade entry

The current unqualified Source adds an internal optional transaction-scope binding
at the native command, Model.edit, root transaction and terminal-failure owners.
A captured binding surrounds the original kernel body before its command/target
locks; the original SQL owner still begins, retries and commits or rolls back.
Final pre-commit/result-read receipt revalidation, protected business-clock
frontiers, journal semantics and all public-v2 native refusals remain in place.
The binding itself grants no permission. Checking that a callback is a function
is not proof of its origin, selected profile, database or authority.

Generated HTTP and agent edits bind their existing prepared authority facade
only when the actual graph selects the same database provider and complete
runtime connection identity (provider/cluster/database/authority, environment and
Secret coordinates). A matching environment spelling alone is insufficient.
HTTP read/cross-store and agent foreign-state paths do not gain this early scope;
their existing behavior is not evidence of public-native compatibility. Processors
require one exact provider/connection identity across their handlers, and bind
both normal command and terminal-failure entry to that genuine facade. Existing
startup preparation is reused, not moved into a late business-lock interval.

Scope-safe metadata forwarding omits the original scope slot from every spread
and carries only its captured DATA value. Both actual nested operation families
capture their scope fields before the parent database/driver awaits, retain
source-object association and refuse unseen replacement metadata. Later accessor
replacement cannot run through lookup/rest forwarding. Other metadata retains
ordinary own-enumerable spread receiver semantics. The original named revalidator
Get still runs on its original receiver before rest, including inherited and
non-enumerable fields and throwing getters; rest excludes that field to avoid a
second read. This copying machinery is not a new authority proof.

Root/nested optional bindings are forwarded on the original SQL handle; existing
nested kernel execution remains under the root scope. The callback wrapper joins
one registered body, retains nullish/body/wrapper failures and duplicate denial,
and cannot substitute the returned kernel result. It supplies no deadline for a
hung body or wrapper. An absent binding preserves the legacy path; that path is
not newly qualified for mixed lock ordering. Workflow, reactive, AI usage and
other writers without this selected same-store binding are outside this slice.
No future public-native assembly may infer whole-graph compatibility from it.

Neutral controls cover inert lifetime/dispatch inverses, actual embedded-SQL
facade ordering and rollback, root/nested and Model.edit forwarding, terminal
rollback, selected-connection inverses and real emitter Source assertions. These
controls are authored UNRUN. Semantic types, SQL concurrency/replica behavior,
compatible built artifacts and original consumer adoption remain unqualified.
This is connected lock-scope implementation, not completed fact association,
public factory/admission, root settlement, concurrency or public-result support.

## One ordering for participating canonical writers

Choose catalog→application-authority→existing business-lock order for the future
integrated public/native path. Retain the native kernel's existing command,
change-scope, primary-row and participant ordering inside that business phase;
do not independently reorder those locks or capture the protected business clock
early to obtain admission time. The existing SQL admission clock remains distinct.

The owning integration must enter the actual authority facade's existing scoped
transaction **before** the native kernel takes business locks. Its logical
scope must cover accepted work and original final revalidation; PostgreSQL
transaction locks remain held through the real outer commit/rollback. Returning
from `withinTransaction` itself is not commit: the original SQL owner still
settles the transaction after all accepted work joins. This is a lock/transaction
scope, not a replacement authorization predicate. The same genuine facade still
validates current receipt/policy at the real boundary.
Do not call a method labeled pre-commit early merely to acquire its locks, add a
callback that returns true, or skip the existing final revalidation.

The smallest connected source slice is an internal kernel/facade binding and its
actual generated HTTP, processor, agent and nested-writer callsites. It must
retain the original SQL owner/retry/commit and exact selected authority/profile
binding. A DTO flag or matching connection name is insufficient. Neither an
arbitrary user callback nor a new public raw-transaction API is the binding.
Required authority preparation must use the existing owning startup lifecycle
before admission, not lazy first-use migration/activation while business locks
are held. Missing prepared ownership refuses before entering the handler.
No particular new API spelling is selected by this design.

A new public factory must not assume older target-first writers have changed.
Its compatibility/adoption proof must cover all participating canonical writer
artifacts and their actual owning lifetime; mixed or unknown ordering remains
unsupported until reconciled. This does not request global OS/vendor cleanup,
claim compatibility with arbitrary external SQL, or authorize retiring an old
process. Existing application-owned rollout/drain and custody rules remain.
Bounded lock contention/deadlock handling must preserve original uncertainty;
a database retry is never implicit permission to repeat an unproved effect.

## Facts come from the kernel, not the receipt callback

The current revalidator context supplies transaction and trusted-context digest;
it does not supply actual command input, selected model, locked before-state or
staged target. Supplying caller JSON to that callback cannot fill the gap.
The native edit context currently carries delivery/time and its handler scope
ends before final revalidation; it is not an existing before/staged-fact reader.
Do not borrow that handler context or protected clock as the missing proof.
A genuine internal projection must bind all of the following while the actual
kernel frame, SQL object and root invocation are live:

- Current root policy and exact declared child/version/permission/manifest.
- The actual selected command and runtime model contract, decoded input and its
  canonical digest, effective target key and model-owned decoded identity.
- The actual locked existing model value, initialized candidate where relevant,
  and final normalized staged value/action at the corresponding decision point.
- Same owning transaction, native delivery, target revision and protected clock
  context. A number or digest alone supplies none of those capabilities.

Scope target fields mean the authored model value represented by the runtime
model schema (the kernel's spec/value), not an invented HTTP object or a renamed
`{spec, status, revision}` wrapper. Model identity is separately derived with the
existing identity codec; it is not guessed from an input field called id.
The projector must resolve exact declared field paths against that model schema
and their actual values. It may project only required fields rather than copy a
whole private row, but absent, unsupported or unproved fields stay unresolved.
It must not serialize getters, arbitrary callbacks, private rows or rights into
HTTP output, diagnostics or an authorization receipt.

The pure scope-DATA predicate can calculate both permission and child-operation
scope results only **after** this association is established by the real owner.
It cannot establish the association itself. Its existing bounds and conservative
missing/type/negation rules remain; there is no cap increase or silent omission.
An all expression also requires genuine command/model/input ownership.

## Decision points follow the actual staged action

Use the kernel's actual initialized/deleted/staged state, not a caller-selected
action label or the display name of a custom command.

| Actual action | Before handler/business mutation | Final decision before durable model/transition/outbox writes |
| --- | --- | --- |
| Create/initialization | Hold the existing absence/identity fence. Check both scopes against the exact schema-bound initial candidate **before** the kernel's initialization INSERT. | Recheck both against the actual normalized final candidate and unchanged identity. |
| Update/custom change of an existing target | Check both against the actual locked before-value and identity before handler/participant work. | Recheck both against the actual normalized staged value and identity; changing a row outside the admitted scope cannot commit. |
| Delete | Check both against the actual locked existing value and identity. | Reprove current root/child authority and the same original target; do not fabricate an empty after-row as scope evidence. |

This is a deliberately conservative first contract. A create whose needed scope
facts become available only after its early initialization write is unsupported
until the owning kernel can stage that creation safely; unknown does not mean
allow. Values filled by database defaults, final normalization or the protected
recording frontier must be their actual values at the relevant point. Do not
invent them from input, capture protected time early, or omit their restrictions.
A compiler/owner may refuse an unsupported field/operation shape. Consumers must
not rewrite business policy around this temporary subset and call it complete.

Any accepted failed proof must taint/join the original public owner even if a
handler catches it. Existing savepoints do not make a failed root current again.
Retained originals still go to original observation before new policy, clock,
quota or business dispatch; no fact projection reconstructs a historical result.

## Root lifetime, counters and terminal settlement

The application lock can conservatively serialize actual owning transactions,
but the current one-original-per-repository-frame restriction does not prove
one root across multiple repository instances borrowing the same transaction.
The initial integrated shape should admit exactly one public root per actual
native outer owner, registered before work, and hold its admission until that
owner's actual commit/rollback settlement. Do not release a concurrency slot
when a provisional method returns, its caller times out or a participant queue
stops accepting. Queue/ingress and failed-attempt bounds remain separate work;
the existing committed-request counters do not supply those guarantees.

Reuse the existing native inbox/results and original input/result-read rules.
A public root needs an immutable mapping from its stable original coordinate to
its **own** exact journal result and bounded public projection in the same outer
transaction. A nested model result or the ambient event journal is not an
arbitrary root handler result. Policy/version/profile changes cannot select a
new original or recompute the mapping from current configuration. Storage-format
migration and independent current public-result-read policy must be explicit;
no parallel result database or new public reader is selected here.

Only actual successful outer commit permits a completed public acknowledgement.
Pending stays pending. A declared business rejection may be journaled with its
committed request charge only under the genuine owner's defined settlement
contract. An authority/scope/expiry failure must preserve the current rollback
rule; do not silently convert it to a successful v1 rejection record. Unknown
commit keeps uncertainty and requires original observation before any permitted
retry, never current-model restaging or a replacement idempotency key.

## Next owning source and qualification boundary

Implement the connected internal fact projection at these actual kernel points
and its genuine selected revalidator/authority scope, with normal writer ordering
and compatibility included. Keep the current public/native guards closed while
the root journal/current reader, full admission lifetime and actual factory are
incomplete. This document creates no new review tier or unrelated feedback gate.

Relevant neutral controls must cover create-before-insert, update-before/after,
delete, wrong model/key/input/version, missing/default/protected fields, copied or
expired facts, both-scope failure caught by a handler, actual same-SQL ownership,
normal-writer versus public-root lock ordering, mixed old-writer refusal, original
replay after policy withdrawal, unknown commit and journal/response loss. Use the
existing controlled SQL/kernel fixtures and ordinary supported source tooling;
a pure predicate or lock sketch is not an executed transaction/concurrency proof.
Tests/runtime remain unrun until their real command admission permits them.

Source anchors: `executePostgresModelCommand`, `lockedModelObject` and
`executeFunctionNativePostgresTransactionBody` in
[the native kernel](../packages/archimancy/src/model-command-postgres-runtime.ts);
[`ApplicationOperationAuthorityRuntime`](../packages/operations/src/runtime.ts)
and its existing `withinTransaction`/`revalidate` methods;
[canonical repository locking](../packages/operations/src/public-invocation-postgres.ts);
and the actual revalidator producers in
[HTTP](../packages/compiler/src/application-http/index.ts),
[processors](../packages/compiler/src/application-processors/index.ts) and
[agents](../packages/compiler/src/application-agents/index.ts).
