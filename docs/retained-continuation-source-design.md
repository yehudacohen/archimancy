# Private retained continuation component

Status: **unselected Source; tests authored but UNRUN**. No package export,
public authoring API, deployed factory/store, route or current-rights admission
selects this component. The existing signed-envelope/search cursors remain
integrity mechanisms, and transaction-owned model cursors keep their lifetime.

This chooses the server-retained option for the concrete confidential-progress
gap. It introduces no encryption protocol or guessed key. A pointer consists of
a fixed version plus32 system-random bytes. Payload, principal, query and counters
stay in a private retained record; the store indexes a namespace/purpose-bound
hash of the pointer and expected principal DATA. Foreign-principal lookups do
not address the original row. The pointer itself is **not read authority**.

The private owner binds application, purpose, generation and every finite limit
once. Principal/context/current-authorization/query/source binding is captured
from closed JSON and compared on every lookup. These coordinates are DATA. A
future genuine server factory must obtain them from current admitted authority,
reprove actual source/read rights at page return, and use a real selected store;
neither a caller literal nor a matching digest can stand in for that obligation.
No principal-required/native/query-only guard is changed here.

Entries have bounded JSON state, explicit issuance/expiry, a full limit-content
digest and stable store coordinates. A new owner rejects different
generation/policy records but never creates a fresh quota namespace; this
owner-local comparison is not an authoritative global revocation fence. The store contract must enforce
application/purpose and principal record+FULL encoded-byte ceilings atomically,
refuse collision/capacity/uncertainty, and never evict live entries to make room.
There is no automatic reset, renewal or replayed issuance. Expired-row retirement
must release only actually retired storage/counters under the actual store owner.

Issue/read return only after the owning repository transaction resolves, with
original record readback and clock/expiry reproof after commit. Revoke compares
the exact original record and verifies absence in that same transaction. Accepted
work is registered before repository dispatch; callback entry and every storage
dispatch are fenced, and the original owner callback result is retained instead
of trusting an outer return DTO. Issue results are frozen before repository code
can observe them, and a reentrant clock cannot close then release private state. Premature outer return stops late dispatch and
joins accepted callback work before failing. Close stops new work and joins
commit/rollback, accepted callback work and post-commit validation. Joining does not cancel or bound a
hung driver: the future actual owner's external deadlines remain required.

This is not confidentiality against a compromised server/store. Repository
errors/payloads stay on the private failure path, never public diagnostics. The
external handle has no application encryption key to rotate; changing the owned
generation makes prior-generation records unreadable to that new owner. The
actual factory must retire old owners and reprove the genuine current generation;
constructor labels alone cannot globally revoke another live instance. Store
encryption/key lifecycle remains with the
selected storage service. A future encrypted-wire alternative would require its
own authenticated-envelope and key-lifetime design, without readable fallback.

Still missing: a maintained durable adapter with real atomic counters/retention,
actual current-admission/source binding and genuine factory, private model/RLS
or equivalent ownership, restart/revocation/currentness, and original application
qualification. The inert transactional Map test is not that adapter, real SQL
concurrency, a new admitted principal, native selection or a supported public API.
No production runtime use or customer claim is granted by this Source addition.


Owner-local resource/lifetime fences are explicit: at most the configured
1..256 accepted pending operations, checked before another repository dispatch,
and a nondecreasing observed clock floor prevent locally observed expiry from
reviving after clock rollback. These are per owner instance. The actual factory
must prevent owner proliferation and provide trusted restart/generation/current
rights behavior; these local checks are not global quotas or durable clock proof.
All43 intended controls remain authored and UNRUN while M2 owns the host.

Same-owner repository reentry is refused before opening another outer transaction; independent caller roots retain their finite pending-work admission. This adds no callback authority or actual SQL adapter.

Independent frozen predecessor review F1 is accepted: the post-commit clock may reenter close, so accepting state is checked after the clock callback. Causal issue/read controls close only on clock invocation3/2 after the outer commit, retain the actually committed row, and expect output refusal/joined failed close. These43 controls remain UNRUN; earlier generic close cases are not substituted for this path.

## Private process-local repository Source candidate

The concrete unselected repository implements this protocol in one owned
JavaScript process/instance, using a serialized queue and a private bounded Map.
It atomically commits an independently copied draft after its callback and all
accepted logical work join. The original callback result is returned only after
that point. Any accepted logical failure remains sticky even when caught by the
callback; callback failures discard the whole draft. Retired transaction scratch
is cleared independently of committed rows, and captured late/foreign-scope
transaction objects cannot dispatch. This is not a durable/native/SQL adapter.

Application/purpose and the complete seven-limit policy are captured from closed
constructor JSON. The actual store enforces namespace and principal entry/FULL
encoded-record UTF8 byte limits. Generation changes do not create new counters
inside that instance. Caller-supplied larger limits or mismatched policy/scope
refuse; collisions and wrong original-content CAS never overwrite live data.
Proven expiry is retired only in a committed draft. The clock floor is local and
nondecreasing; rollback cannot revive an expiry this instance already observed.
Logical quotas are not an exclusive JavaScript heap allocation guarantee.

At most the selected1..256 queued/active transactions and16 logical methods per
transaction are admitted. The initial clock is inside the active transaction
scope, so reentrant transaction dispatch refuses before waiting on itself. A
close request made from that same scope is refused without claiming shutdown or
joining its own transaction. Actual shutdown must be called by the owning outer
lifetime; it stops new acceptance, joins registered work and reports failed work
without clearing retained rows or claiming zeroization. A hung trusted callback
can still hold shutdown pending; no forced cancellation or external deadline is
invented by this Source component.

One real private repository instance may be shared across owners of the same
namespace. Creating another instance creates another volatile store: it is NOT
global admission, migration, revocation or restart recovery. The genuine future
factory must prevent instance proliferation, admit/reprove current principal and
source rights, and choose explicit loss/restart behavior or an actually durable
adapter. Tokens remain random pointers and are never read authority. No package
root/subpath, handler, server route or provider factory selects this class.

Twenty new controls target the actual private repository and its composition
with the original owner, rather than a second copied Map fixture. They are
authored and UNRUN; the earlier43 owner cases and143 private policy cases also
remain UNRUN. Compiler124 results, the separate56145 development artifact and
actual downstream application feedback do not qualify this component.
