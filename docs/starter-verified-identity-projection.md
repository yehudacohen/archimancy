# Preserving verified identity association

## Maintained Ory runtime source candidate

The existing `@archimancy/start-agentic/identity-runtime` functions
`authenticateAgenticProfileRequest(request, profile, association?)` and
`authenticateOptionalAgenticProfileRequest(request, profile, association?)`
accept an optional `{ dependencies, project }` association. An authored selected
identity provider may use that third argument; built-in profile callbacks omit
it and retain their normal policy. This is a Source candidate, not installed
consumer qualification or an automatic provider/dependency selection API.

The runtime snapshots the selected application, callback/dependency references,
clock and canonical revision inputs. The genuine Ory adapter verifies the
session and produces provider evidence. The SAME maintained workspace selector
and owning PostgreSQL membership lookup then establish current workspace
scope. Only after that does the callback receive frozen bounded evidence and
`{ application, profile, now, dependencies, signal }`. It may replace attributes
and narrow expiry; it cannot return identity, roles, audience, trusted context
or canonical revisions. Canonical admission fields are constructed only by the
runtime after the callback. An admitted principal is not stripped and recycled
as purported verification.

Reserved workspace roles/context are cleared before each current workspace
lookup, so an earlier owner role cannot carry into another workspace. Other
verified roles remain. Session reads may preserve authentication without a
usable workspace, and receipt-backed progress keeps its existing authentication-
only policy; neither supplies workspace authority to the association. Projection
failure is outside those fallback catches, so it cannot restore old attributes
or become anonymous. Optional bad credentials still reject and absent credentials
do not run the association. Cancellation waits for the actual callback promise
and rejects its late result; it does not claim to terminate ignored cancellation.

`dependencies` must be supplied through the authored provider's existing static
callback capture and selected server dependency path. This argument is not a
new dependency resolver, database connection selector, role bootstrap or proof
of selection. The runtime does not freeze/mutate provider capabilities. The
owning runtime rechecks expiry after the actual association promise settles;
the application's normal canonical admission checks still apply.
No built-in profile wiring, one-time operator admission, HTTP/readiness policy
or live identity effect is enabled by this Source change.

Focused integration controls use the actual Ory adapter and runtime with inert
HTTP/PostgreSQL responses; they cover verification/lookup/association order,
managed facts, credential negatives, cancellation joining, captured inputs,
session/progress failure policy and cross-workspace roles. They are authored,
not yet executed. Normal artifacts, independent review and real selected
consumer adoption remain necessary. Earlier preparation history below remains
an account of its own Source cutoff, not current functionality or a pass.

## Historical internal preparation (unchanged record)

# Preserving verified identity projection: internal source preparation

`packages/start-agentic/src/identity-evidence-projection.ts` contains the internal
preservation kernel for a future Starter composition hook. It is not exported
by the package root, selected by an identity provider, or called by the current
authentication runtime. This source alone does not supply a usable application
hook or unblock identity admission.

The composition owner must supply genuinely verified provider evidence, the
selected application/profile, trusted time, resolved server dependencies and the
owning request signal. No DTO, hash, principal or dependency object proves that
origin. The kernel deep-copies and freezes bounded own JSON data before calling
the projection. It retains the original identity, principal ID, audience, roles,
authentication method, session and trusted context. A projection can return only
a complete replacement attributes object and an optional canonical UTC expiry.
Omitting attributes removes earlier attributes; omitting expiry preserves the
verified expiry. Existing provider offset timestamps retain their current
accepted parsing semantics. An explicit new expiry must be valid, later than
the captured trusted time, and no later than the original expiry when present.

The complete projection return is bounded to 8 KiB, original evidence to 64 KiB,
and both to 4,096 visited values and depth16. Accessors, proxies, custom
prototypes, symbols, cycles, non-finite numbers, undefined members and sparse or
extended arrays refuse without invoking user coercion or toJSON. This is JSON
data validation, not a sandbox for application callbacks.

Cancellation withholds new projection dispatch and refuses a late result. The
original callback promise remains awaited after cancellation. A callback which
ignores abort and never settles therefore remains pending; a timer cannot prove
that it stopped or joined. The future runtime must apply its fresh expiry and
admission checks after this await and preserve its original ownership protocol.

Principal ID and provider identity ID are independent existing coordinates.
For example, the maintained Ory adapter creates an application-qualified
`principal:<application>:ory:<subject>` and `identity:ory:<subject>`. This kernel
never renames either coordinate to satisfy a product policy. Associations must
bind their actual meanings rather than infer equality or authority from a
matching subject string.

Exact existing Source: `packages/identity-ory/src/kratos.ts`,
`OryKratosIdentityAdapter.authenticate` lines146-160 constructs the principal
from the selected application and verified subject while retaining
`evidence.identity`; `normalizedKratosSession` lines507-513 constructs the
provider identity from the raw verified Kratos subject. At source cutoff
e5ac382b51473d735cfb556e9f5d23904415fe2e these are different stable namespaces.
The application principal includes the selected application; provider identity
retains issuer and subject separately. Equal subject alone is not an admission
or cross-application association. The neutral controls deliberately use distinct
principal/identity IDs. No actual identity or session body was inspected.

## Remaining coupled composition work

Before this becomes a supported Starter hook, implement and qualify all of:

- Capture the authored projection callback and its actual static dependencies
  through the existing callback boundary, including packed/imported helpers.
- Resolve only the selected typed server configuration; no ambient environment
  read, browser-selected admin connection or nonselected Local dependency.
- Invoke after genuine verification and before canonical admission and ordinary
  workspace processing. Preserve receipt-progress behavior, session-read
  fallback, optional absent-versus-invalid semantics, identity HTTP and readiness.
- Keep projection failure outside the workspace fallback catch: failure cannot
  silently regain removed attributes or become anonymous admission.
- Preserve cancellation and final fresh expiry validation. No added role,
  principal override, bootstrap authority or expiry extension.
- Qualify the complete source path, exact artifact and owning consumer adoption.

## Genuine Kratos evidence producer (source candidate)

`OryKratosIdentityAdapter.authenticateEvidence(request, context)` now uses the
same session request, expiry/kind checks and trusted negative classifications
as `authenticate`. Its context explicitly supplies the selected application,
audience, trusted context and optional trusted clock. It returns typed
`provider-identity-evidence` with the original, distinct principal and provider
identity IDs, authentication method, session, roles and expiry. It never adds
catalog/authority revisions, admittedAt or a trusted-context digest.

The existing `authenticate` calls that shared verification path and constructs
its same canonical fields from its existing context. The new route does not
strip fields from an admitted principal. Its verified facts still require the
normal canonical admission owner; returned or copied JSON is not an admission
token. It introduces no new role derivation, Ory metadata source, profile,
provider, session fallback or credential adapter.

The normal constructor/definition capture, selected dependency delivery and
workspace/optional/HTTP integration listed above are still open. This adapter
method is a functional source candidate, not the complete Starter hook or a
permission to replace its outer authentication behavior. Nine successive small
in-memory Source cases pass (the earlier five plus evidence shape and three
negative session cases). Standard loader, vertical tests, semantic types, exact
artifacts and a real selected provider remain unqualified. No external identity
service was contacted.

The evidence context is copied before awaiting provider verification, including
nested JSON context, so a caller's later mutable alias cannot replace those
selected values in the returned facts. The added context-drift control passes
with the reused nine-case prefix (ten Source cases total, not nineteen
independent cases). This snapshot is still DATA, not origin or admission proof.

The ordinary vertical cases are authored but not yet executed. A small direct
Node22 source check passed24 preservation/negative cases after correcting an
initial import-only failure (`isProxy` belongs to `node:util.types`). The bounded
member traversal follow-up passed25 direct cases; the final pre-canonical
managed-field refusal follow-up passed30, reusing that same complete direct
prefix. These are successive checks, not79 independent cases. Neither
that check nor this internal module qualifies callback capture, generated
runtime, provider verification, selected dependency delivery, consumer auth or
serving performance. The already delivered compiler artifact remains unchanged.

## Existing Ory cancellation prerequisite

The current Source follow-up forwards `Request.signal` from Kratos session
verification to its maintained transport. An already-aborted transport caller
refuses before fetch. Cancellation after fetch or body consumption is rechecked
before accepting the response, including an empty late response. Caller
cancellation remains `ORY_CANCELLED`; the existing timeout, response branding,
byte limit, unauthorized-versus-unavailable and role derivation contracts remain.
This asks the owning fetch to cancel; it does not claim termination of an
injected fetch which ignores its signal or provider/resource absence.

Three ordinary vertical cancellation cases are authored but unrun. Five small
in-memory first-party Source controls passed: no dispatch for a pre-aborted
transport, refusal of a late empty response, ordinary response success,
pre-aborted session withholding, and genuine adapter-shaped distinct IDs/roles.
That check used Node's builtin type erasure and a fixed Source-only module
linker with inert fetch responses. It is not the standard installed loader,
Vitest, semantic types, a real Ory service or the composed Starter hook. No
network/provider effect occurred. Exact package adoption and the complete
composition checks above remain necessary.
