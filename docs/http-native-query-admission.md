# Native queries inside typed HTTP handlers

Typed HTTP callbacks retain captured query references in the application graph,
including their native query identity. Each generated route receives only its
declared queries. After explicit gateways are registered, authoring places uncovered
reads in a private generated receiver; later explicit declarations take precedence.
Inferred receivers retain placement provenance. When entrypoint exports create the
public browser boundary, explicitly exported queries move there while unexported
siblings remain private. A query bound by a function-native HTTP route remains
callback-owned even when the entrypoint also exports its model or query; hosted
public-surface materialization retains that query on the same compiler-inferred
generated receiver, with its namespace and top-level cursor Secret unchanged.
Empty inferred receivers and stale exposure edges are removed. Authored internal
gateway assignments remain authoritative.
Compilation requires one generated gateway per query and compatible namespace.
Each gateway retains its own cursor Secret. HTTP delegation uses the application's
internal-operation credential with a distinct signed-envelope purpose, so queries
with independently keyed gateways may share one HTTP handler. The HTTP worker does
not receive the gateways' cursor signing keys. Local and cloud artifacts retain
the gateway endpoint dependencies; local ports come from deployment bindings.
Private receivers reject unsigned query requests, including otherwise authenticated
browser requests. Existing signed task and internal-operation paths remain available.

The handler delegates a bounded snapshot request using the existing signed-envelope
implementation and HTTP query transport. The signed HTTP-query purpose is separate
from workflow service-query tokens. It retains the original authenticated principal,
identity kind, authority revision, trusted context and HTTP admission receipt; a human
request is never converted into a service principal. Tokens bind the exact query,
normalized input and gateway audience, expire within the query budget and original
admission lifetime, and are accepted only for the compiler-declared source route.
Invalid internal tokens fail closed without public-authentication fallback.

The query gateway still applies query authority, scoped selection, snapshot budgets
and database isolation. Route authorization does not imply query permission. The
bridge returns the actual gateway snapshot and cursor and validates output and input
identity. It neither loads application SQL directly nor synthesizes a cursor.
Each delegated query owns its gateway snapshot; it cannot observe uncommitted writes
in a caller-side transaction or claim atomicity with separate route effects.
Incoming cookies and authorization headers are not forwarded, redirects are refused,
and gateway denials retain an appropriate status without copying private diagnostics.
There are no automatic retries. Cancellation and deadlines bound the request.

Owner tests cover capture, generated worker/gateway artifacts, concurrent human
identities, tampering, expiration, audience/query/input/route binding and denial.
Actual installed cross-process read, retained data, revocation and consumer UX
remain separate integration obligations until recorded on the packed cohort.

Root schema identifiers are preserved by the shared SDK validator. An absolute,
fragment-free `$id` does not prevent validation of local JSON Pointer references or
instance constraints. Embedded resource identifiers and external references remain
unsupported and fail closed; the validator never fetches a schema by its URI.
This follows the distinction between root identifiers and embedded resources in
[JSON Schema's structuring reference](https://json-schema.org/understanding-json-schema/structuring).

## Modular applications and selected profile identity

A base application module may export its composition before a deployment module
supplies `IdentityProvider` through `application.profile('local', ...)`. If a typed
HTTP callback captures a private native query, its inferred receiver must not demand
that provider during base composition discovery.

Only compiler-inferred internal HTTP receivers may defer a missing identity at that
stage. After applying the selected profile, the compiler resolves their authentication
using the same provider callback decoder as the generated public gateway. Missing,
ambiguous or nonportable identity still fails compilation before artifact emission.
Explicit gateway authentication and already-resolved choices remain authoritative.
No permissive placeholder callback, browser fallback or additional identity system is
introduced. Private receivers still require signed workload admission.

The modular two-file pipeline regression first reproduced the starter's zero-provider
error, then compiled the selected callback into the private receiver and verified its
signed admission boundary and HTTP endpoint dependency. Four facade regressions cover
selected identity, missing/ambiguous providers and unchanged explicit authentication.
Twenty facade tests, the modular pipeline test and the existing native HTTP query
artifact test pass. Archimancy and compiler package type checks pass; lint reports only
three pre-existing warnings in touched files. Exact packed starter startup and real
session/job acceptance remain required after reviewed integration.

## Namespace defaults for compiler-owned receivers

An application may omit an explicit namespace. Its compiler-owned private query
receiver and generated exported-query gateway then follow the effective namespace
of the typed HTTP callers that depend on those queries. The compiler reuses
`applicationServerNamespace`, including generated workload defaults, rather than
inventing a separate application-name namespace for the gateway. An explicit graph
namespace remains the default for the generated public surface; explicit gateway
placements are not rewritten.

A compiler-owned receiver shared by HTTP callers in different namespaces fails with
a placement diagnostic instead of choosing one arbitrarily. Existing HTTP/gateway
same-namespace checks and cursor Secret isolation remain enforced. Applications can
make placement explicit when that ambiguity is intentional.

The pipeline matrix covers private and explicitly exported queries with omitted and
explicit namespaces. Run `node scripts/run-http-query-profile-tests.mjs`: it runs
one case per process, verifies exactly one test executed per case and refuses an
out-of-date matrix count. `test:implemented` invokes this runner. Running all four
full compiler graphs in one worker previously crashed after two cases; that failed
run is preserved in the private qualification record. Cross-namespace rejection has
an additional facade regression. Exact packaged starter replay remains required.

## Explicit standalone query classification

A standalone `application.query(id, options)` supports
`.public({ anonymous: true })` using the existing query-only anonymous snapshot
contract. It preserves the query ID, callable binding, read dependencies and
handler. Its declared `authorize` callback still runs; a permissive callback alone
never classifies a query as anonymous. The default remains authenticated
application policy. `.public()` also requires authentication and removes a prior
anonymous classification.

Anonymous transport still requires the existing qualified optional IdentityProvider
admission, current operation catalog and query receipt. Invalid presented credentials,
query policy denials, scoped data access, snapshot budgets and subscription restrictions
remain enforced. This classification does not publish an internal query gateway,
create a role grant or change data partitioning.

The query gateway marks an admitted anonymous snapshot with
`subscriptionBehavior: 'unsupported'`. The default React query store uses this
marker for mounted reads and preserves it through loader hydration. The client
refreshes on mount or remount and through `refresh()`, with current admission
checked on each snapshot. Live invalidation remains available only when the
gateway admits a subscription.

`new ApplicationQueryClient(transport, { staleTimeMs })` sets how old a confirmed
snapshot may be before a mount re-reads it (default 0). A snapshot hydrated from
the server render, or read earlier, that is younger than this is shown on mount
without a request; a subscribed query resumes from its server-issued cursor. A
reset that only refuses the cursor (`cursorExpired`, `cursorInvalid`) keeps the
snapshot and re-reads it when it reaches that age. Every other reset re-reads at
once, because the answer may differ.
