# Native GET aliases with explicit gateways

An authored `http.get(name, path, query)` remains an explicit read route when the
application adds an unrelated gateway. Queries used only by GET aliases receive
the same inferred internal HTTP query receiver as private reads captured by POST
handlers. Existing gateway coverage is reused rather than duplicated.

The application host forwards the authored GET alias to that receiver. An alias
on an internal receiver does not publish its canonical query endpoint or unrelated
private query operations. The native query still owns input validation, admission,
snapshot consistency and database authorization.

Authoring tests cover GET-only receiver placement and repeated composition
inspection. Host tests cover alias forwarding and exclusion of canonical internal
query routes. Actual packaged GET, owner isolation and retained workflow checks
remain necessary; this routing repair changes no provider or assembly selection.

For an internal receiver, only an exact authored GET path/query pair uses the
configured identity provider directly. Admission then follows the same principal,
trusted context, query authorization and database policy path as public query
reads. A POST to that alias, another query identity, or a canonical internal
snapshot/subscription endpoint cannot use this exception. The HTTP adapter retains
the original request; no client-supplied forwarding header establishes trust.
Signed HTTP-handler and task admissions remain required for private operations.

This changes generated gateway behavior and requires regeneration/repacking; no
stored-state or admission-envelope migration is introduced. The emitted admission
regression exercises authenticated and unauthenticated aliases plus method, path
and query mismatches. Actual packaged provider/RLS evidence is still required.
