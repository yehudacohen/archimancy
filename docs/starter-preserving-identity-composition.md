# Preserving Starter identity composition

`AgenticStarter.identity(options, context, IdentityProvider.named('browser'))`
remains the one Ory identity implementation. A selected private provider may
request the existing `authenticate`, `authenticateOptional`, `handle` and `ready`
operations as typed dependencies. Both authentication operations accept an
optional second `AgenticProfileIdentityProjection<TDependencies>` argument from
`@archimancy/start-agentic/identity-runtime`.

Pass that argument from the server-only selected composition, using its actual
resolved provider operations as `dependencies`. Use the same projection for
required and optional authentication. Forward `handle` and `ready` from the same
selected browser provider. Do not create a second Ory assembly, reconstruct its
endpoints, strip an admitted principal into purported evidence, or infer rights
from the dependency object.

The maintained runtime verifies the Ory session and applies its existing
workspace-admission or session-fallback policy before invoking
`project(verifiedEvidence, context)`. GET-session fallback (including invalid
workspace selectors or an unavailable membership store) and receipt-progress
may supply authenticated evidence without a workspace ID or workspace roles.
The callback must handle that absence or fail closed; it cannot restore or
promote the withheld authority. Projected attributes are not workspace grants.
The context carries the application name, Ory adapter profile, current time,
request AbortSignal and supplied selected dependencies. Its `profile` is the
`AgenticOryIdentityProfile` (`starter`, `dedicated` or `external`), not the
application assembly-profile name. `AgenticStarter.identity` forwards
`starter` for both authentication operations even when the implementation is
bound in an application profile named `local`.

Keep a profile-only association in the corresponding selected implementation
using `application.profile(name, profile => profile.provide(...))`. Existing
`defineApplicationProviderRuntime` non-secret `parameters` can carry that
implementation's explicit policy to its constructor; those parameters must
equal the enclosing capability implementation's `configuration`. They are
selected implementation policy, not an independent attestation of the executing
assembly-profile name.

A provider-private constructor's `runtime.assemblyProfile` supplies the actual
selected assembly plan's application, name, digest and implementation ID. The
compiler derives this immutable context from its existing current selected-plan
grant and emits it only for that exact implementation branch. Legacy
installation-profile construction has no such context; absence must not be
converted into an assembly-profile claim. Require
`runtime.assemblyProfile?.name === 'local'` in the selected constructor before
creating a Local-only association. Keep that check at the selected construction
boundary; the preserving callback's `context.profile` still means the Ory adapter
family. No new second authentication assembly or request/environment lookup is
needed.

This metadata is not a principal, credential, live grant, proof of application
readiness or transferable authorization token. The generated workload's existing
artifact/currentness/selection and provider admission remain authoritative; an
arbitrary object with the same shape proves none of them. Do not accept a
caller-supplied string or `parameters` field as a replacement. This constructor
context requires a compatible normally built compiler and public package;
earlier Starter archives alone do not acquire it.

The callback can replace `attributes` and narrow
expiry; omission removes old attributes. It cannot replace identity, subject,
audience, roles, trusted context, catalog/authority revisions or admission stamps.
Canonical admission remains with that original runtime after the callback joins.
Cancellation or callback failure withholds admission; an ignored abort does not
claim callback effects have stopped. Existing session/workspace fallback rules
are not expanded by the hook.

Ordinary one-argument calls preserve existing behavior. A provider constructed
with `IdentityProvider.fromEvidence` is still an alternative selected verifier,
not a way to recycle an already admitted Starter result. When delegating to
Starter with this hook, keep the existing admitted-result mode instead.

This source contract requires a compatible normally built Starter package. An
installed declaration or earlier artifact without the second argument does not
acquire it from this document. Source tests and runtime-kernel controls do not
prove real session/operator adoption or a customer journey.
