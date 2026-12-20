# RFP: Source-Owned Development Journeys

**Status:** Accepted for implementation; architecture frozen on 2026-08-30

**Audience:** Archimancy maintainers, application authors, Builder implementers, and testing-tool authors

**Requested by:** The v0.9 semantic-completion and 1.0-readiness program

**Revised:** 2026-09-12

**Target:** Archimancy v0.9 development/testing surface; may stabilize independently

## Executive summary

Archimancy applications span browser actions, operations, models, events, jobs, workflows, providers, and
infrastructure. Unit tests and deployment health checks do not express the user journeys that should remain
true as the graph changes. External scripts can test them, but then Builder cannot discover affected
journeys, the compiler cannot infer dependencies, and evidence cannot use the same typed application
handles.

This RFP introduces `journey()`: a source-owned, development/testing-only acceptance artifact. A journey
uses typed identity fixtures, calls the same public application handles as real users, and asserts results,
state, events, authority, plan, or UI behavior. It can run locally, against a deployed application, or
through a browser driver depending on declared requirements.

Journeys never ship as production orchestration and never bypass normal authority. They are isolated,
explicitly cleaned up, graph-discoverable, and suitable for Builder's impacted-test selection.

## Existing functionality that must not be duplicated

| Capability | Existing boundary to reuse |
| --- | --- |
| Test runner | Existing unit/integration/E2E runner integrations |
| Application invocation | Callable models, operations, jobs, workflows, queries, and clients |
| Identity/authority | Existing identity fixtures, trusted admission, roles/grants, resource checks |
| Deployment | Local and deployed profiles/provider bindings, plan/apply, physical resources, test namespaces |
| Browser execution | Existing application E2E/browser test adapters |
| Evidence | Application events, graph, plan, OTel, and runtime evidence stores |

Journey adds discovery, fixtures, dependency attribution, isolation, and a common assertion experience. It
must not become another workflow runtime or proprietary test framework.

## At a glance

```ts title="src/journeys/publish-post.journey.ts"
export const PublishPostJourney = journey(
  "post.publish.v1",
  async context => {
    const author = await context.identity({ roles: [Author] });
    const reviewer = await context.identity({ roles: [Reviewer] });

    const post = await context.as(author, () =>
      Post.create({ title: "Hello", body: "World" }),
    );

    await context.as(reviewer, () => post.approve());

    await context.expect(Post.get(post.id)).toMatch({ status: "published" });
    await context.expectEvent(
      application.events.of(Post.events.updated),
      event =>
        event.subject.id === post.id && event.detail.current.status === "published",
    );
  },
);
```

## Problem statement

The most important product behavior often crosses every architectural layer. Handwritten E2E tests know
URLs, pods, tables, brokers, and provider details rather than application semantics. They are hard to
select incrementally, difficult to run locally, and poor documentation of the intended programming model.

The framework needs a lightweight acceptance artifact that remains application-native without hiding the
real system under test.

## Normative decisions

1. `journey()` is development/testing only and is excluded from production runtime bundles.
2. Journeys invoke public typed application handles; they do not receive private provider clients by
   default.
3. Identities are explicit fixtures established by the framework, not roles passed directly as trusted
   principals.
4. `context.as(identity, closure)` uses normal admission and authorization.
5. Every run has an isolated scope, stable run ID, deterministic fixture seed, cleanup lease, and evidence
   bundle.
6. Cleanup is ownership-aware and fails visibly; it never deletes resources outside the run lease.
7. Local/deployed/browser modes share one journey declaration where their required semantics match.
8. The compiler discovers handle dependencies through the closure graph.
9. Builder may select impacted journeys from graph changes, but an explicit full suite remains available.
10. A journey is not a durable workflow and cannot become production state.
11. A journey that needs HTTP uses the versioned `JourneyIdentityPublicHttpTransport.v1` capability and
    an opaque client bound to a real identity fixture. It cannot receive a host token, cookie, raw fetch,
    private provider client, or a test-only route.

## Architectural boundary

Archimancy owns journey discovery, typed fixtures, isolation leases, semantic assertions, dependency
attribution, deployment adapters, and evidence bundles. Existing test/browser runners own execution
mechanics. Applications own product journeys and fixture intent; providers own deployment-specific setup
only behind the shared contract.

## Execution modes

### Local

Runs against local providers and generated gateways. Used for fast feedback and semantic conformance.

### Deployed

Runs through the real published application boundary against a concrete deployment/profile. It cannot
import server implementations directly.

### Browser

Adds browser interaction and visual/accessibility assertions while retaining the same fixture and evidence
identity. Browser steps are explicit so headless UI machinery does not enter non-UI journeys.

A journey that selects a native option declares both `browser` and `browser-native-select`. Selection uses
an accessible target and identifies the option by its submitted value or exact visible text. The adapter
must read the selected option back from the native control and return both its value and text; the runner
verifies that observation before the step can pass. An adapter without this optional capability blocks
before the handler with `JOURNEY_PROVIDER_INCOMPATIBLE`.

```ts
await context.browser().select(
  { by: 'label', value: 'Delivery speed' },
  { by: 'text', value: 'Scheduled delivery' },
);
```

## Isolation and cleanup

A journey run receives a unique isolation contract:

- application environment/run scope;
- identity and resource fixture namespace;
- scoped idempotency keys and event cursors;
- owned resource labels/annotations or database scope;
- cleanup deadline and orphan policy.

Cleanup executes in reverse owned-dependency order and verifies absence. A failed cleanup retains evidence
and prints a bounded remediation command; it is not swallowed as test noise.

Framework-created fixtures register ownership automatically. Application or external effects register an
explicit cleanup receipt:

```ts
const customer = await Billing.createTestCustomer(...);
context.owns(customer, {
  cleanup: () => Billing.deleteTestCustomer(customer.id),
  verifyAbsent: () => Billing.customerExists(customer.id).then(Boolean).then(exists => !exists),
});
```

`context.owns(...)` records authority, identity, dependencies, timeout, retry, and orphan policy before the
effect is considered a usable fixture. An unregistered external effect is visible as unowned evidence and
cannot be claimed as automatically cleaned.

Parallel runs may not share mutable fixtures unless the journey explicitly declares a read-only fixture.

## Application fixture admission

Application-owned fixture requirements are typed declaration data, separate from resources created and
registered through `context.owns(...)` during execution:

```ts
journey('catalog.review.v1', handler, {
  fixtures: [{
    id: 'catalog.baseline.v1',
    kind: 'application-data',
    version: 'v1',
    owner: 'catalog-fixtures',
    parameters: { records: 2 },
  }],
});
```

After creating and validating the run isolation lease, the owning execution adapter must return exactly
one admission for every declared requirement. An accepted admission includes immutable fixture identity,
owner, run-scoped lease, and optional redacted evidence. A rejection includes the requirement ID, owner,
and reason. Missing, duplicate, undeclared, expired, or foreign-scope admissions fail closed. Any rejection
returns a `blocked` `JourneyResult` with `JOURNEY_FIXTURE_UNAVAILABLE`; the journey handler is never
entered. Adapters do not infer or fabricate application fixtures.

Fixture evidence is normalized to the public `kind`/`reference`/optional `digest`
record before handler construction. Accessors, methods, non-plain provider objects,
extra private fields, and credential-shaped values fail with
`JOURNEY_EVIDENCE_REDACTION_FAILED`, zero handler steps, an empty fixture result,
and a stable versioned failed result.

The handler resolves the exact accepted record through its declared ID and
expected owner. The returned fixture identity, owner, active run lease and
evidence are immutable. Undeclared IDs, owner mismatch and leases outside or
expired for the active run fail closed before application actions; the seed is
never a substitute for this record.

```ts
const fixture = context.fixture('catalog.baseline.v1', 'catalog-fixtures');
await context.expect(fixture.fixtureIdentity).toEqual(expectedFixtureIdentity);
```

## Assertions

The initial surface supports:

- typed result/error matching;
- authoritative model/query state;
- application event occurrence or absence;
- job/workflow/Saga terminal evidence;
- authority allow/deny and redacted explanation;
- graph and plan assertions;
- browser DOM/accessibility behavior;
- bounded eventual assertions with source-attributed timeouts.

Assertions operate on semantic handles. Physical provider assertions require an explicit advanced adapter
and do not appear in ordinary product journeys.

## Identity fixtures

`context.identity(...)` asks the application's configured identity test capability to create a real fixture
principal with requested application traits. Roles or memberships are fixture inputs, not proof of
authority. The resulting identity enters through the same admission adapter as production requests.

Secrets and credentials are scoped to the run and redacted from evidence.

### Identity-bound public HTTP transport

`JourneyIdentityPublicHttpTransport.v1` is the only generic journey capability
for a fixture-authenticated public HTTP call. A declaration must also require
`identity-fixtures`; the execution adapter must provide both a fixture-bound
opaque client and independent fixture revocation. The client accepts an
application path, public request data, and returns a public status/body record.
It deliberately has no authentication-header, cookie, host-selection, token,
raw-`fetch`, private-client, or test-bypass surface.

```ts
const author = await context.identity({ label: 'tenant-a' });
const otherTenant = await context.identity({ label: 'tenant-b' });
const authorHttp = await context.publicHttp(author);
const otherHttp = await context.publicHttp(otherTenant);

await context.expect(authorHttp.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 200 });
await context.expect(otherHttp.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 403 });
await context.revokeIdentity(author);
await context.expect(authorHttp.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 401 });
```

The runner checks this declared capability before `begin()`, fixture creation,
`runAs`, browser work, or client use. If an identity-fixture-capable adapter
lacks the transport or either lifecycle method, it returns a zero-step,
capability-specific `blocked` result with
`JOURNEY_PROVIDER_INCOMPATIBLE` naming `JourneyIdentityPublicHttpTransport.v1`.
This is the same in local, deployed, and browser modes; it is not a passed
substitute for a missing physical or browser journey.

`context.identity()` seals and registers the adapter-issued fixture before it
returns it. Matching the current run ID or copying claims is not admission:
`context.as`, `context.publicHttp`, and `context.revokeIdentity` accept only
that exact context-issued object before they invoke an adapter. A forged,
substituted, unknown, or cross-run object is rejected without public-client,
revocation, or `runAs` effects. The issued record and its identity claims are
frozen, so claim mutation cannot turn a tenant fixture into another principal.
Revocation applies to that issued fixture; a later reissued fixture is a new
registered object with its own independently observable lifecycle.

## Dependency discovery and Builder

The compiler records models, operations, event handles, jobs, workflows, providers, pages, and assertions
used by each journey. Builder can then explain:

```text
Changed: Post.events.updated
Impacted journeys:
  post.publish.v1
  moderation.reject.v1
Reason: direct event assertion
```

Dynamic dependencies that cannot be proven statically require an explicit broad declaration; they never
silently disappear from impact analysis.

## Graph and evidence

Journey declarations appear in a development graph separate from production deployment state. A run
produces a portable evidence bundle containing contract/version, source revision, deployment/profile,
provider and physical-resource receipts, fixture identities, steps, assertions, application events, traces, plan
digest, cleanup outcome, and redacted
diagnostics.

Every run returns a versioned `JourneyResult` with journey/run/source/deployment identities and provider/
physical-resource receipts, deterministic fixture seed, step and assertion outcomes, selected dependencies,
evidence references, cleanup disposition, and terminal status
`passed | failed | blocked | cleanupFailed`. Provider-native logs remain linked evidence rather than being
copied into this stable schema.

`JourneyResult.lifecyclePhases` is the ordered, frozen two-phase provider lifecycle
record. `lifecycleAttestations` retains the original monolithic v0.9 compatibility
record, but it is not evidence that a live ordinary readback preceded teardown.
The monolithic call is rejected within a declared phased journey; existing
non-phased journeys keep the original API.

## Deployment and provider adapters

Local mode may call generated in-process clients only when those clients traverse the same admission and
authority boundary as production. Deployed mode uses the published HTTP/event/application protocols and
cannot import server implementations. Browser mode is a deployed/local application client plus an
explicit browser-driver capability; DOM selectors and screenshots do not become semantic application
handles.

An assertion unsupported by the selected profile/provider combination is `blocked` with
`JOURNEY_PROVIDER_INCOMPATIBLE`; it is never skipped as passing. One journey may declare mode-specific
presentation steps around a shared semantic core, but provider choreography cannot leak into the normal
journey declaration.

### Two-phase provider lifecycle qualification

A journey requiring `provider-lifecycle-phased` and `application-commands` calls
`context.attestLifecycleDelivery(liveRequest)` while provider-owned resources
remain available. The provider adapter returns a run/lease-bound delivery proof:
exact command/event causation, acknowledged stream sequence/cursor, processor
stop/restart, advanced cursor, no replay and zero duplicates. This phase has no
absence field and must never claim teardown. The handler next uses ordinary
`context.readApplicationState(query, input)` through the generated application
query client to verify projected state. Only a successful query is recorded as
the exact readback operation; a test-supplied flag or failed query does not
advance the lifecycle.

`context.attestLifecycleTeardown({ delivery: liveProof, absence: resources })`
then asks the provider to remove and verify the exact scoped resources. The
request must hold the frozen delivery proof returned by this same context,
not a copied or foreign proof; it cannot precede readback or another pending
phase. The teardown proof repeats the run/lease, provider, processor, resource,
event and acknowledged delivery cursor, names the observed readback query,
proves every requested scoped absence, and includes separate redacted provider
and physical-resource receipts. Missing adapters block before setup, and a
pending delivery without teardown fails the journey. Wrong identity, replay,
foreign resources, unproven absence, invalid phase order or unsafe evidence
never become a passing phase/result. Source-level adapter regressions are
contract checks, not physical provider qualification; the original retained
application journey still has to run against its exact packed adapter/provider.

The local supervisor session exposes a narrowly scoped
`observeJetStreamLifecycle(resourceId, stream, durableConsumer, expectedTransportIdentity?)`
read while its declared managed NATS container and lease are live. It reads the
named JetStream stream/consumer, delivered message subject and `Nats-Msg-Id`,
delivery cursor and durable ack floor without broker mutation. The lease and
persisted state corroborate, but cannot mint, the in-memory session authority;
literal owner-supplied/ambient NATS endpoints and substituted state roots are
rejected. Its snapshot is explicitly `transport-only`: matching subject and
message ID do **not** prove exact command/outbox causation, payload identity,
processor restart, no replay/duplicates or scoped teardown/physical absence.
Those require separately maintained provider/application source evidence before
a complete `attestLifecycleDelivery` or `attestLifecycleTeardown` proof exists.

The next bounded causal source seam reads a committed PostgreSQL event outbox
row joined to the exact command inbox and durable result (command message ID,
idempotency key, outbox ID, event contract and model revision). It checks the
persisted envelope ID/causation/partition/revision and payload equality before
digesting canonical JSON; the published-at row is not itself a broker ack.
The live native supervisor can then compare that canonical envelope digest
against the stored named JetStream message bytes/`Nats-Msg-Id` and durable
ack cursor while both declared local PostgreSQL 17 and NATS 2.11 containers
remain live. The stored outbox contract/partition and the owning NATS event
publisher derive the only acceptable event subject before broker observation;
the caller's subject is comparison-only. The PostgreSQL model revision is an
opaque runtime revision, not the journey's positive numeric event revision.
This `outbox-to-transport-only` observation does not mint a
`JourneyLifecycleDeliveryAttestation`: no runtime-owned processor
stop/restart, post-restart cursor advance, replay/duplicate count or exact
isolation-scoped physical receipt is inferred. It also cannot mint a
teardown phase; only an ordinary generated query readback in the same journey
and independently verified scoped PostgreSQL/NATS absence would permit that.

The next source seam carries the compiler-authored processor artifact's exact
durable event-consumer identity into the typed local supervisor process plan.
Validation requires its exclusive reload group, exact managed JetStream
provider/consumer and dependency; a shared group, foreign consumer or web
process cannot be selected as the owned processor. A live native supervisor
may accept only its own frozen outbox-to-transport delivery object, recheck
that broker cursor, stop/start the bound process under its existing reload
operation and join a *second* committed PostgreSQL event to a later durable
JetStream ack/cursor. A previously minted delivery is invalid after an
intervening plan/reconcile epoch or changed owned PostgreSQL/NATS runtime
generation, even if a retained broker message and the old plan digest can
be reread; reject before broker access or processor stop. Durable cursor
advance requires explicit monotonic consumer delivery and consumer ack-floor
sequences as well as stream position; a changed stream component with an
unchanged consumer sequence cannot pass. That receipt is explicitly
`owned-process-restart-and-transport-only`: neither a single retained cursor
nor a later message proves no replay, zero duplicates, application event
revision mapping or same-run readback. Provider-owned broker redelivery/
duplicate history and a successful ordinary generated query are still
needed before lifecycle delivery can attest; only after that readback may
scoped, exact-lease PostgreSQL/NATS teardown/physical absence be measured.
No caller-supplied absence flag, forged disk lease or local reset alone is
an absence proof. An unsupported capability must block, not synthesize a
passing `JourneyResult`.

## Durable action reconciliation

The semantic command seam is available to non-browser journeys through
`context.submitCommand(...)`, `context.reconcileCommand(...)`, and
`context.readApplicationState(...)`. Maintained adapters bind those calls with
`applicationClientJourneyAdapter(...)` to generated `ApplicationCommandClient` and
`ApplicationQueryClient` instances; they do not expose provider routes,
client-supplied roles, or fabricated receipts. A command request may carry an explicit operation
(`commandId`) and idempotency identity, while progress, rejection/failure, and durable result remain
server-owned observations. An adapter that cannot perform both command admission and durable readback
blocks before handler entry with `JOURNEY_PROVIDER_INCOMPATIBLE`.

A read-only journey declares `application-queries` and binds a generated
`ApplicationQueryClient` through `applicationClientJourneyAdapter(adapter,
{ queryClient })`. It does not need to supply a command client or claim command
authority. A journey declaring `application-commands` still requires both the
generated command and query clients and blocks before setup if either method
is absent. In both forms, `context.readApplicationState(...)` uses the public
generated query client; a test-local state map is not a substitute.

Journeys reuse the public `ApplicationCommandHandle` rather than owning a second mutation store. A handle
exposes the command ID and idempotency key selected before submission. If submission may have committed but
its acknowledgement and progress cursor were lost, `context.reconcileCommand(handle)` refreshes the same
handle through the transport's optional identity-only reconciliation operation. It records that identity
and the observed durable result in `JourneyResult.actions` and never resubmits the command.

The native HTTP command transport implements this for canonically authorized commands by looking up the
persisted admission using command, binding, command ID, and idempotency key. It revalidates current
result-read authority before returning the original durable result and a fresh signed progress cursor.
Unknown or ambiguous identity remains unresolved; it does not authorize a replay.

A visible mutation journey declares `browser-application-actions`. Its browser
adapter performs the visible action and returns the public command's immutable
`ApplicationCommandIdentity`. Only that JSON-safe identity crosses a DOM or
driver boundary. The adapter then calls `ApplicationCommandClient.rehydrate(...)`
to resolve the original retained handle, or an exact equivalent after page/driver
rehydration, and `context.browser().action(...)` verifies the full command,
command-ID and client idempotency tuple plus client-owned handle provenance before
returning the handle. `reconcileAction` repeats that provenance check, so a
structurally matching object cannot provide command-store authority.
Client handles are frozen before publication; adapters cannot replace their
identity, snapshot, refresh, subscription, or disposal behavior after provenance
is granted.

```ts
const handle = await context.browser().action({
  by: 'role', role: 'button', name: 'Apply plan',
});
const state = await context.reconcileAction(handle);
await context.expect(state.durableResult).toEqual('succeeded');
```

Both `action` and `rehydrateAction` are required when the adapter declares the
capability. An unavailable bridge blocks before handler entry. A visible action
that is denied or resolves a mismatched identity is terminal journey evidence;
it cannot be reported as an unavailable-provider block or retried as a click.
Every call also verifies that the journey declared the capability and that the
adapter still supports it before invoking either method. A browser adapter clears
or snapshots identity on the exact target and waits for a fresh identity produced
by that click; stale DOM state, another element, reload, or a preceding action
cannot satisfy the observation.

## Diagnostics

- `JOURNEY_FIXTURE_UNAVAILABLE`
- `JOURNEY_AUTHORITY_SETUP_FAILED`
- `JOURNEY_DEPENDENCY_UNRESOLVED`
- `JOURNEY_ASSERTION_TIMEOUT`
- `JOURNEY_ASSERTION_FAILED`
- `JOURNEY_ADAPTER_FAILED`
- `JOURNEY_CLEANUP_INCOMPLETE`
- `JOURNEY_PROVIDER_INCOMPATIBLE`
- `JOURNEY_EVIDENCE_REDACTION_FAILED`

Adapter-produced evidence that contains a credential-shaped value fails closed
under `JOURNEY_EVIDENCE_REDACTION_FAILED`; the unsafe evidence references are
discarded rather than copied into the portable result.

## Implementation increments

1. Freeze declaration, identity fixture, isolation, and assertion contracts.
2. Implement local mode over existing application clients.
3. Add compiler dependency discovery and Builder impact selection.
4. Add deployed mode and portable evidence bundles.
5. Add one bounded browser-backed Agentic Start adapter and accessibility/diagnostic assertions. The
   adapter API may remain internal or experimental; trustworthy browser evidence is release-blocking even
   when a general public browser-testing platform is not.
6. Qualify cleanup, parallel isolation, and failure recovery.

## Acceptance

- GuestBook, Chirp, and Agentic Start each own meaningful journeys in source.
- The same semantic journey runs locally and against one maintained profile/provider deployment where
  applicable.
- Identity fixtures pass through real admission and authority.
- Parallel runs cannot see or delete each other's state.
- External fixtures are explicitly registered with cleanup and absence verification before use.
- Builder correctly selects and explains impacted journeys.
- Failed cleanup is actionable and never hidden.
- Local, deployed, and browser adapters return one versioned result/evidence contract and never mark an
  unsupported assertion as passing.
- Native option selection verifies the actual selected value or visible text, and an adapter without the
  declared capability blocks before the handler.
- Every declared application fixture has one pre-handler admission; rejection returns immutable evidence
  and a precise blocked result without entering the handler.
- A lost command acknowledgement can be reconciled once through its retained command ID and idempotency
  key with no second publication.
- Journey code reads as product behavior rather than infrastructure choreography.
- The release-blocking Agentic Start browser journey starts from a clean generated consumer, establishes a
  real authenticated session, visits every claimed primary route, verifies streaming and reconnection,
  completes one approval/result path, and performs accessibility smoke checks.
- Browser failure evidence includes the visited-route ledger, screenshots, console output, failed requests,
  stream/reconnect state, and runtime diagnostics. A route absent from the visited ledger cannot pass.
- Builder's browser journey additionally exercises Conversation, Plan, Changes, Preview, Evidence, scoped
  approval, validation, apply/discard, and conflict-safe undo. These assertions are release-blocking and
  cannot be removed by omitting Builder from generated output.

## Non-goals

- production workflow/orchestration;
- replacing the underlying test runner;
- automatically generating every test;
- hiding provider-specific qualification suites;
- granting test identities production authority.

## Definition of done

`journey()` is ready when it expresses source-owned product behavior succinctly, runs through real public
boundaries, preserves normal authority, isolates and cleans up reliably, and gives Builder trustworthy
dependency and evidence data.
