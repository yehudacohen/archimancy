# Native model operations inside typed HTTP handlers

A typed HTTP handler can call a declared native model operation such as
`Entry.create(...)` after its route has passed authorization. When that operation
is used only through compiled HTTP handler bindings, the compiler records it as
internal application policy restricted to HTTP. The handler's declared operation
aliases and request scope determine which operations it can invoke; the runtime
still authorizes each invocation and retains the normal command checks.

This does not publish a separate model command endpoint or make the operation
public. The enclosing route must have an authority classification. An explicit
model classification, scope or transport restriction remains in effect. A model
operation also exposed through a command gateway, MCP tool or agent requires its
own classification; an authorized HTTP caller cannot supply that missing policy.
Dependencies shared with durable workflow handlers retain both internal transports.

Even a typed HTTP route with no direct model operation persists authorization
receipts. Its transactional store follows the unqualified IdentityProvider's
explicit database-provider binding when that binding resolves to one runtime
environment; otherwise a unique model authority named `application` is the
canonical store, with a one-physical-store fallback for simpler applications.
The compiler projects that same connection Secret and a workload dependency
on the selected provider. It never chooses a database by graph order. A missing
explicit binding, conflicting canonical stores, or multiple stores without a
semantic authority fails closed; route model effects can add other consumer
connections without changing the receipt authority. This fail-close applies
equally when a route touches exactly one of several stores: its effect model
does not nominate that store for admission receipts. Only an application-wide
identity binding, unique canonical authority, or a physically single-store
application can do that.

Previously, catalog generation classified an HTTP handler's internal dependency
as externally published. Ordinary native model calls then prevented the host's
authority provider from becoming ready unless the application added a model-level
classification. Declaring a model operation public merely to clear that error was
not the intended authoring path.

Regression coverage discovers real TypeScript model and HTTP declarations and
checks catalog validation, unchanged explicit restrictions, mixed public command
exposure and runtime policy/transport denial. These checks do not establish real
database, HTTP, RLS or restart acceptance. The original packed starter must be
rerun using the complete integrated package cohort before those gates can close.

## Owning transaction during revalidation

A native pre-commit check must use the same transaction handle as the active
application authority scope. The existing runtime facade rejects a different
supplied handle before it can run revalidation queries; repository nesting must
not silently ignore that handle and validate against an ambient transaction.
Same-handle nesting remains supported. A new wrapper object is not proof that two
handles represent the same physical transaction.

Revalidation now passes through that existing facade check. A controlled regression
uses canonical grants and a declared pre-commit boundary to check same-transaction
revocation and rollback restoration, alongside the foreign-handle inverse. It is
prepared Source coverage, not yet an executed SQL or native-application result.
Borrowed callback completion still does not establish outer commit. This change
adds no principal, permission, public route, transaction API or cross-store grant.
