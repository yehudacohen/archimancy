# Native result-read authority

Permissions and grants may declare `authorizationUse: 'result-read'`. Omission
retains invocation authority. A reader receipt cannot authorize invocation or
pre-commit effects, acquire an invocation reservation, or promote a reader-only
grant into an invocation role or delegation.

Lookup checks current identity, catalog, operation, audience, transport and
scope. Every requested result-read target must be provably inside the current
operation, grant and permission bounds; a nonempty symbolic conjunction is not
that proof. Target evidence cannot substitute a different requested target.
Unknown implication refuses. Current revalidation retains the selected backing
grant and permission; revocation or scope tightening denies access.

An existing current invocation grant may supply narrow lookup eligibility,
subject to those same scope checks. An invocation role alone cannot supply
lookup eligibility; a current canonical backing grant is required. Its lookup receipt
remains reader-only; a new write still requires separate invocation admission.
Bounded reader-only grants refuse until read reservation semantics are qualified.
Lookup does not reserve or consume an invocation grant.

Native HTTP integration and original-result matching are covered by the owning
native edit source slice. This contract does not authorize private financial
writes or qualify an original application journey.
