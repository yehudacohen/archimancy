# Retained workflow admission intent

Generated workflow gateways bind each new admission lease to a versioned canonical
SHA-256 digest of validated input, the original verified principal identity, and
its trusted-context digest. The lookup key remains workload caller, workflow
contract and original idempotency key; changing input or owner does not silently
create another run under that key.

Current start authorization runs before convergence on every request, including
replay. The retained digest is an equality check, not an authorization receipt.
It excludes session timestamps, roles and authority revisions, allowing renewed
sessions to reattach only after current policy authorizes them. A changed trusted
context fails closed; applications must not treat arbitrary context changes as an
implicit ownership transfer. No raw input or identity is written into the lease.

Both the in-process pending entry and the durable lease compare this intent before
returning an existing run. New leases retain it before provider dispatch. Lease
refreshes and persistence conflict retries check it again. Equal duplicate requests
reuse the original provider run, including a terminal failure; this is not replay.

## Existing records

An older lease without `archimancy.com/admission-intent` returns
`WORKFLOW_ADMISSION_INTENT_UNBOUND` internally. A mismatched bound intent returns
`WORKFLOW_ADMISSION_INTENT_CONFLICT`. These exceptions currently pass through the
existing sanitized gateway failure response; they are not new public typed errors.
Neither condition modifies history, reduces retention or dispatches another run.
Do not backfill ownership from a retrying caller, delete the lease, or choose a new
request ID to bypass this check. Deployments with existing unbound records need a
separately reviewed reconciliation/migration based on authoritative original
admission evidence. This change alone does not recover those records.

## Qualification and remaining boundaries

`packages/compiler/test/workflow-start-admission.vertical.test.ts` executes emitted
convergence against a controlled lease boundary. It covers equal/conflicting input,
owner and scope; concurrent duplicate isolation; fresh worker reattachment; legacy
preservation; and canonical/stable intent. Existing authority cases exercise role
and grant revocation independently against the maintained authority service.

Public owner-scoped attach/status and authenticated reference observation/cancellation
are described below. Retained recovery intent, provider replay identity and
lost-dispatch reconciliation remain separate obligations. This focused regression does not prove
provider restart behavior or safe economic replay. Qualify packed gateways and
actual service boundaries before adopting this change as downstream acceptance.


## Read-only gateway lookup prerequisite

The internal authenticated gateway accepts `POST /v1/workflows/:contract/runs/lookup`
with the original gateway `idempotency-key`, validated workflow input and a fresh
signed source admission. It reuses current start authorization and then compares
retained owner/input intent. Applications reach this boundary through the authored
HTTP lookup below. Do not construct provider-admin calls in a browser.

The response distinguishes `unobserved` (no retained lease), `unresolved` (matching
lease without both provider identity and admission time), and `admitted` (matching
retained provider identity with phase observation). An admitted response includes
admission/observation times and phase/start/finish status only. It deliberately omits
outputs, progress, error payloads, raw provider IDs and reusable run references;
existing result/cancel catalog operations are not newly granted by status lookup.

Lookup does not create, replace or delete a lease, reconcile provider dispatch,
start a run or replay an attempt. `unobserved` must not be interpreted as proof that
nothing executed. A provider 404 now raises the existing `providerUnavailable`
observation failure rather than inventing an `Admitted` execution phase. Exact
lookup preserves the retained admission fact and returns
`observation: { state: 'unavailable', reason: 'providerUnavailable' }` without a
status/phase when provider observation fails. Successful reads include
`observation: { state: 'available' }` alongside their status. Neither unavailable
observation nor retained admission permits a recovery dispatch. Provider attempt
revision/child lineage and explicit observation uncertainty still need qualification
before a recovery decision can use this endpoint.

One-shot `run.observe()` callers must preserve their retained run reference when
handling `providerUnavailable`. For authenticated HTTP workflow calls, the private
gateway maps that transient failure to the retained `Admitted` lower bound after it
has verified the sealed reference and current authority. The bounded `run.result()`
poller therefore continues observing the same run ID instead of interpreting
provider visibility lag as a rejected request. This does not assert that execution
started, expose a provider error, redispatch, or shorten the timeout. Real
retained-history and provider-loss campaigns remain required before failed-attempt
recovery acceptance.

The original gateway key is currently namespaced by the originating HTTP invocation
(application/server/route/principal/trusted context/request key), then workflow
contract and caller key or input/occurrence. A different status route cannot safely
recompute it from its own invocation. The authored lookup integration must retain or
reconstruct the original invocation under current owner authority; this patch does
not instruct application code to copy framework hashing or use a fresh start key.

The generated HTTP worker centralizes invocation and dispatch identity
derivation. Existing namespace bytes remain unchanged: renewed
roles/authority revisions do not change the owner namespace, whereas a different
owner, trusted scope, route or HTTP request key does. Explicit workflow keys remain
stable across invocation occurrences; unkeyed calls retain their occurrence index.
An emitted-code regression pins a pre-refactor namespace digest. Lookup reuses
this derivation only after resolving an explicitly authored original
operation, without executing its handler or replacing current authority checks.

## Authored original-request lookup

A status route declares aliases to existing typed ordinary HTTP operations in the
same server. These references are compiler metadata, not commands to execute:

```ts
const CheckSubmission = http.post('check-submission', '/submissions/status', {
  input: SubmissionInput,
  output: type({ state: 'string' }),
  workflowOrigins: { submission: StartSubmission },
}, async ({ input }, context) => {
  const observed = await context.lookupWorkflowStart(ProcessSubmission, input, {
    alias: 'submission',
    requestIdempotencyKey: input.requestId,
    workflowIdempotencyKey: input.requestId,
  });
  return { state: observed.state };
});
Publisher.can(CheckSubmission);
```

The original route must declare the requested workflow/task. The context accepts
only a compiler-registered workflow handle and an authored origin alias. Forged
handles, unrelated routes, foreign servers and webhook origins fail closed. The
original handler never executes during lookup. Authorization runs for the current
status operation and current workflow start policy, followed by retained input and
owner equality. The origin reference grants no authority. It is not a replay of
the original route's custom policy; declare any required current read restriction
on the status route as well. Lookup is unavailable from authorization callbacks or
outside the active authenticated handler scope.

Callback discovery captures the workflow handle passed as the first lookup argument,
including an imported object's static member. Authors do not need internal generated
binding options. Reconstructing its original application module inside the request
handler is invalid: it can register a second application rather than use the admitted
runtime. The packed ordinary-source fixture guards this integration boundary.

Supply the exact original schema-valid workflow input, original HTTP request key,
and original explicit workflow key. Both keys are bounded to 256 characters;
the HTTP key is trimmed as at original admission, while the workflow key retains
its original bytes. For an originally unkeyed workflow call, supply its positive
safe-integer `occurrence` instead of `workflowIdempotencyKey`. Do not guess an
occurrence or use the current status request's key. Oversized historical keys and
unsupported origins need a reviewed compatibility path, not a replacement request.

The result is the read-only admission/observation union described above. It never
hydrates a run or returns results, provider IDs or recovery permissions. A different
owner's namespace cannot reveal the original lease. A current denied workflow
permission still fails authorization before any retained lookup. The current
request's admitted identity and scope are framework-owned; clients cannot override
them with lookup input. Existing legacy intent restrictions remain in force.

Emitted-handler regressions check signature/current authorization before lookup,
non-disclosure of private result data, and absence of start/persist/reference-signing
calls. Lease regressions check unknown/unresolved/retained and conflicting/legacy
outcomes without writes. Actual signed-gateway, authored HTTP and legacy evidence
reconciliation qualification remain open.


## HTTP attachment and current owner proof

Generated HTTP workflow handles implement the existing
`attach(reference, admittedAt)` method. The caller must retain the exact reference
and the admission time returned by observation. Attachment checks contract and
reference shape, observes through the gateway under the current HTTP admission,
checks the retained admission time, and only then returns the handle. It does not
start or replay a run. Subsequent observation/result polling and cancellation carry
that request's verified admission; application options cannot replace it.

New signed references include a digest of the original identity/trusted scope and
the original input digest. Gateway GET/DELETE requires a fresh framework-signed
source admission, matches the original owner/scope, then rechecks current canonical
start authority against the retained input digest. The existing result/cancel
catalog descriptors remain intact; this does not introduce read-only delegation or
make workload tokens a substitute for human ownership. The enclosing HTTP operation
must also authorize its caller. Current policy denial prevents provider access.

Gateway observations return the retained gateway admission time consistently rather
than replacing it with a provider creation time. Started/finished timestamps remain
provider observations. A different publisher with equal roles is still a different
owner. Changing roles or session timestamps cannot forge the owner digest, and
retaining a reference cannot bypass revocation of the current start permission.

Legacy references without owner/input proof fail closed. The change does not migrate
old references or leases or recover failed attempts. Original-invocation lookup
can inspect a newly bound admission when a start response was lost; legacy records
still require reviewed evidence reconciliation. Do not issue a new objective or delete
history to bypass this boundary.


The HTTP caller preserves gateway 401/403 as authorization responses, using
`workflow_authorization_denied`, instead of turning them into generic server 500.
The internal gateway allows a bounded 64 KiB header envelope to accommodate the
32 KiB signed admission, 8 KiB reference and workload token; signature validation
retains its existing tighter payload limits.

## Server-side original result observation

An authenticated HTTP handler can call
`context.readOriginalWorkflowResult(workflow, originalInput, origin)` using the same
authored `workflowOrigins` reference and exact original HTTP/workflow keys as
`lookupWorkflowStart`. The result type is either `{ state: 'not-ready', lookup }`
or `{ state: 'ready', lookup, result }`. Only an observed successful run with an
actual retained output that validates against the authored workflow output schema
can return `ready`. This is a single observation, not a wait, start, retry or recovery.

This method exists only in the admitted server-handler context, not authorization
callbacks or browser handles. It resolves the original current-owner namespace,
checks current route and workflow start authority, and compares the retained original
input/owner intent before provider access. It never returns a reusable run reference.
The separate existing status lookup continues stripping all outputs. Application
handlers must explicitly project a public response and keep private results internal;
a schema accepting private output is not permission to disclose it to a browser.

The internal result-lookup route uses the same admission proof as ordinary lookup.
Failed, cancelled, timed-out, running and admitted runs provide status only. Missing
provider records or missing/non-object completed output stay unavailable. Invalid
typed output fails the read rather than becoming a successful empty object. Legacy
leases without original intent still fail closed; absence does not prove non-admission.
This capability neither creates future retention records nor reconstructs historical
input from current application state. Applications may use a verified preparation
result as the exact input for a subsequent original-workflow lookup, but must preserve
that child's original origin/key and current authority independently.

Qualification still requires actual packed-provider runs, response loss, revocation
and original retained-consumer verification on the integrated source cohort. Focused
compiler/provider tests do not establish those outcomes.
