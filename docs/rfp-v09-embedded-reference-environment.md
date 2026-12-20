# RFP: Embedded Reference Environment and Provider Conformance

**Status:** Proposed; implementation-ready design, non-blocking preview for v0.9

**Audience:** Archimancy maintainers, provider authors, testing-package maintainers, Start authors,
application developers, and release-qualification owners

**Target:** Preview consolidation may land in v0.9; a stable public guarantee requires the evidence in
this RFP and is not silently added to the frozen v0.9 release bar

**Depends on:** Typed provider bindings and profiles, application admission, durable effect receipts and
fencing, canonical scheduling, managed models, OpenTelemetry semantics, `@archimancy/testing`, and the
production provider contracts against which embedded implementations are compared

**Coordinates with:**

- [v0.9 Manifesto](./manifesto-v09-semantic-completion-and-1.0-readiness.md)
- [Profiles and Concrete Provider Bindings](./rfp-v09-profiles-and-concrete-provider-bindings.md)
- [Effect Receipts, Fencing, and Unknown Outcomes](./rfp-v09-effect-receipts-fencing-and-unknown-outcomes.md)
- [Managed Models and Portable Reconciliation](./rfp-v09-managed-models-and-portable-reconciliation.md)
- [Scheduling Semantics and Convergence](./rfp-v09-scheduling-semantics-and-convergence.md)
- [Builder Development Environment](./rfp-v09-builder-development-environment.md)

## Executive summary

Archimancy applications should be testable and runnable locally without installing PostgreSQL, NATS,
Valkey, ClickHouse, Hatchet, S3, Kubernetes, or cloud infrastructure when the application does not require
those systems' durability or distribution guarantees.

That does not justify creating a second, loosely related implementation of every provider from collections
of JavaScript `Map` objects. Bespoke fakes tend to omit transactional boundaries, ordering, cancellation,
schema behavior, failure modes, and restart semantics precisely where tests need fidelity.

Archimancy instead provides one **embedded reference environment**. It composes maintained embedded engines
and official test utilities underneath thin Archimancy adapters:

- PGlite is the preferred transactional relational kernel, initially in `memory://` mode and optionally
  backed by a local directory;
- Effect supplies deterministic clock, cancellation, queues, and in-process wakeups where its primitives
  satisfy the provider contract;
- an isolated in-memory filesystem implementation supplies file and workspace behavior;
- OpenTelemetry's in-memory exporters retain the framework's normal trace and metric vocabulary;
- TanStack AI protocols and adapters remain authoritative for agent conversation, tools, approvals, and
  streaming; deterministic inference is an adapter, not a parallel agent protocol;
- a small binary-capable storage engine may supply object bytes, while Archimancy continues to own object
  intents, authority, metadata, retention, and receipts.

The embedded environment implements Archimancy semantics. It does not imitate every production product or
claim guarantees it cannot supply. Kubernetes reconciliation, AWS services, public DNS propagation,
multi-process fencing, and distributed failure behavior still require their real local or deployed
qualification environments.

The desired product experience is:

```ts title="test/application.test.ts"
import { testApplication } from "@archimancy/testing";
import { embedded } from "@archimancy/runtime-embedded";
import { Application } from "../src/application.js";

const test = await testApplication(Application, {
  environment: embedded.memory({
    clock: "manual",
    seed: 42,
  }),
});

await test.as(Member.alice).run(async () => {
  const post = await Post.create({ body: "hello" });
  await test.drain();

  expect(await HomeTimeline({ memberId: Member.alice.id })).toContainEqual(
    expect.objectContaining({ id: post.id }),
  );
});
```

The application source is unchanged. The embedded environment is selected through the same typed provider
binding model as every other environment, and its weaker guarantees are visible in plan, diagnostics, and
test evidence.

## Problem statement

### Unit fakes are scattered and semantically inconsistent

The repository already contains deterministic provider behavior, hand-built in-memory command adapters,
fake external capability responses, injected transports, and local fixtures. These are useful evidence,
but they do not yet form one coherent application environment.

The result is repeated setup code, different interpretations of time and drain completion, provider tests
that do not compose into a whole application, and a temptation to validate framework semantics against a
fake that does not preserve the production contract.

### Production-shaped local environments are too expensive for every test

OrbStack, real PostgreSQL, MiniStack, NATS, TypeKro, Hatchet, SearXNG, and other maintained services remain
necessary qualification layers. They are not appropriate for every unit test, editor preview, component
test, documentation example, or disposable application session.

Developers need a sub-second or low-second path for:

- testing model commands and transactions;
- draining event handlers and projections deterministically;
- advancing schedules and workflow waits without wall-clock sleeps;
- observing traces and receipts;
- running browser/server examples without a cluster;
- injecting deterministic external results and failures;
- simulating a process restart when persisted local state is selected.

### A fake production promise would be worse than no embedded environment

An in-process queue cannot prove distributed consumer fencing. An in-memory object store cannot prove S3
consistency or IAM. A simulated Kubernetes object cannot prove controller observation, finalization, or
API-server behavior. A deterministic AI adapter cannot prove provider availability or tool-call fidelity.

The embedded environment therefore reports exactly what it implements and refuses bindings whose minimum
requirements exceed those guarantees.

## Goals

1. Run a meaningful Archimancy application without external services when process-scoped semantics suffice.
2. Provide a filesystem-persisted embedded mode for restart, migration, and recovery tests without
   pretending to be distributed.
3. Reuse maintained embedded engines and official test utilities instead of rebuilding storage engines,
   clocks, filesystems, tracing backends, or AI protocols.
4. Preserve the same application-facing model, event, query, command, workflow, Job, Saga, agent, object,
   and capability handles used with deployed providers.
5. Centralize framework semantics that existing production and deterministic providers currently repeat.
6. Make weaker durability, distribution, availability, and isolation guarantees machine-readable.
7. Run one differential conformance suite against embedded and production implementations.
8. Supply deterministic drain, clock advancement, fault injection, snapshots, and diagnostics as testing
   controls rather than application APIs.
9. Keep the dependency surface bounded, auditable, and replaceable behind private adapters.
10. Make the environment useful to `@archimancy/testing`, local Start applications, Builder previews, and
    provider development without making it production infrastructure.

## Non-goals

- Reimplementing PostgreSQL, JetStream, Valkey, ClickHouse, Hatchet, S3, Kubernetes, AWS, or any other
  provider product in TypeScript.
- Claiming distributed durability, multi-process availability, cross-node fencing, cloud IAM, Kubernetes
  reconciliation, or public propagation from an embedded run.
- Adding a second application API or a special mock-oriented domain model.
- Making test controls available to ordinary production application closures.
- Replacing live provider integration and lifecycle tests.
- Selecting embedded implementations implicitly for a production profile.
- Building an arbitrary plugin container or general-purpose service emulator.
- Requiring one physical embedded engine to satisfy every capability.
- Persisting production credentials or resolving application Secrets into snapshots and diagnostics.

## Core architectural decision

The embedded environment is a **profile-compatible assembly of ordinary capability implementations** plus
a testing control plane. It is not a monolithic alternate runtime and does not bypass provider resolution.

```text
Application source
  -> canonical application graph
  -> selected embedded provider bindings
  -> ordinary admission/runtime contracts
  -> embedded engines and Archimancy semantic adapters

Testing control plane
  -> clock, drain, faults, restart, snapshots, observations
  -> never injected into normal application closures
```

Each embedded implementation registers through the same provider contract as its deployed counterpart.
Provider resolution rejects missing or ambiguous bindings normally. Plans retain implementation identity,
guarantee class, engine version, persistence mode, and maturity.

## Environment modes

### `embedded.memory()`

Process-scoped, deterministic, and disposable:

```ts
const environment = embedded.memory({
  clock: "manual",
  seed: 42,
});
```

Normative guarantees:

- state survives for the lifetime of the environment instance only;
- no state survives process loss;
- one process owns all execution;
- concurrency is deterministic only where the test controls scheduling;
- framework transactions and receipts remain real within the selected embedded kernel;
- external effect results are scripted or explicitly delegated;
- no provider may advertise distributed durability or availability.

### `embedded.persisted()`

Local filesystem persistence for restart and migration tests:

```ts
const environment = embedded.persisted({
  directory: ".archimancy/local",
  clock: "system",
});
```

Normative guarantees:

- authoritative embedded state survives a clean process restart and the crash boundaries proven by the
  embedded engine;
- one active writer owns the environment unless a later qualified implementation proves more;
- startup detects an existing incompatible or concurrently held environment and fails closed;
- migrations and schema version are explicit;
- persistent mode does not claim multi-node durability, replication, failover, or production backup.

### Production-adjacent local profiles

`embedded` does not absorb the existing local-cluster and service-backed profiles. A separate local profile
continues to use real PostgreSQL, NATS, MiniStack, Kubernetes, SearXNG, Hatchet, or other services when
their behavior is the subject of the test.

The test pyramid is therefore:

```text
embedded.memory       fast application semantics and deterministic failures
embedded.persisted    restart, migration, local recovery, filesystem persistence
local services        provider protocols and production-adjacent integration
live deployment       ownership, lifecycle, distributed behavior, cloud/controller truth
```

## Guarantee and capability honesty

Every implementation publishes a machine-readable guarantee descriptor:

```ts
interface EmbeddedGuarantees {
  readonly durability: "process" | "localFilesystem";
  readonly distribution: "singleProcess";
  readonly availability: "singleOwner";
  readonly clock: "manual" | "system";
  readonly transactions: readonly TransactionGuarantee[];
  readonly fencing: readonly FencingGuarantee[];
  readonly restart: "none" | "qualifiedLocalRestart";
  readonly externalEffects: "scripted" | "delegated" | "denied";
}
```

Capability requirements use the existing qualification model. A binding that requires a stronger
guarantee fails during planning:

```text
PROVIDER_GUARANTEE_UNSATISFIED

ActorRuntime requires distributed ownership fencing and durable multi-process recovery.
embedded.memory() supplies process-scoped ownership only.

Use ActorRuntime.deterministic() for actor logic tests, embedded.persisted() for qualified local restart
tests, or select a Celld/deployed actor implementation for distributed lifecycle evidence.
```

The diagnostic names the consumer, required guarantee, selected implementation, actual guarantee, and
nearest compatible implementation. It never silently weakens the application contract.

## Reuse-first implementation policy

### Selection criteria

An embedded dependency is adopted only when it:

1. is maintained and has a clear license;
2. works in the supported Node/Bun runtime without runtime package installation;
3. can be isolated per environment instance;
4. supports explicit lifecycle and cleanup;
5. exposes deterministic or controllable behavior where the provider contract requires it;
6. does not require global monkey-patching;
7. has a bounded transitive dependency and supply-chain footprint;
8. preserves binary and structured values without surprising coercion;
9. can be wrapped without exposing its types in stable application APIs;
10. passes differential conformance against the production implementation.

The chosen engine is an implementation detail unless its semantics are intentionally part of a provider
contract. Package APIs expose Archimancy contracts rather than PGlite, filesystem, storage-library, or test
clock clients.

### Initial component decisions

| Need | Preferred reused component | Boundary |
| --- | --- | --- |
| Relational and transactional kernel | [PGlite](https://pglite.dev/docs/about) | Preferred prototype and initial implementation; must pass the required PostgreSQL differential suite |
| In-memory or filesystem database location | [PGlite API](https://pglite.dev/docs/api) | `memory://` for disposable mode; isolated directory for persisted mode |
| Clock, interruption, cancellation, queues, wakeups | Existing Effect runtime and `TestClock`-style utilities | Mechanics only; Archimancy owns occurrence, receipt, checkpoint, and lifecycle semantics |
| File/workspace behavior | An isolated [memfs](https://github.com/streamich/memfs) volume where POSIX-like memory behavior is required | Injected filesystem boundary; never patch global `fs` |
| Simple binary/key-value engine | A qualified [Unstorage](https://github.com/unjs/unstorage) driver or a smaller existing adapter | Bytes and primitive metadata only; never effect, lease, or transaction authority |
| Traces and test observations | OpenTelemetry [in-memory span exporter](https://open-telemetry.github.io/opentelemetry-js/classes/_opentelemetry_sdk-trace-base.InMemorySpanExporter.html) and equivalent maintained exporters | Normal Archimancy semantic spans; testing adds query helpers, not a second telemetry model |
| Agent messages, tools, approvals, streaming | Existing [TanStack AI](https://tanstack.com/ai/latest) contracts and adapters | A deterministic model adapter scripts provider output; Archimancy does not recreate a thread/tool protocol |

These are initial implementation choices, not exemptions from qualification. A prototype may reject a
component and record why. Replacement does not change application source or stable provider contracts.

### PGlite qualification boundary

PGlite is preferred because it can preserve much more PostgreSQL behavior than a hand-written store and
can run in memory or against a local directory. It is not assumed to be a complete PostgreSQL server.

Before promotion, the prototype must exercise every PostgreSQL behavior used by the embedded provider:

- migrations and schema discovery;
- transaction commit and rollback;
- isolation behavior required by commands and projections;
- concurrent callers and connection semantics;
- `FOR UPDATE`, `SKIP LOCKED`, advisory locks, or their declared alternatives;
- JSON, timestamp, binary, array, enum, generated column, and constraint fidelity;
- Drizzle compatibility;
- notification/listening behavior where relevant;
- required extensions;
- restart and interrupted-write behavior in persisted mode.

For each production behavior the embedded engine cannot implement, Archimancy must do exactly one of:

1. preserve the semantic contract in an Archimancy adapter and prove differential behavior;
2. publish a weaker qualified capability and reject stronger consumers;
3. omit that capability from the embedded environment.

It must not approximate the behavior silently.

## One transactional semantic kernel

The embedded environment uses one authoritative transactional kernel for state that must commit together.
At minimum, the following share a transaction when their production contract requires it:

- relational model mutation;
- revision and idempotency state;
- command admission and result;
- event/outbox append;
- effect intent and receipt transition;
- projection invalidation frontier;
- signal issuance/resolution state;
- schedule definition and occurrence state;
- workflow, Job, or Saga bookkeeping when implemented by the embedded runtime.

Effect queues or PubSub may wake consumers after commit, but they are not the source of truth. Missed
wakeups are repaired from persisted due work. This prevents the embedded runtime from accidentally
teaching an event model that cannot survive ordinary interruption.

The kernel uses versioned schemas and one canonical migration source. `embedded.memory()` runs the same
migrations into a disposable database. `embedded.persisted()` records schema version and migration
receipts before accepting application work.

## Capability mappings

### Relational models and queries

Promoted Drizzle models run against the embedded relational kernel. No alternate model declaration or
field mapping is introduced.

The embedded provider supports only the subset proven by differential tests. PostgreSQL remains
authoritative for RLS, server locking, production concurrency, extensions, and other server behavior not
qualified by the embedded engine.

### Commands and transactions

Commands retain ordinary idempotency, context scoping, authority, revision, result, event, and receipt
semantics. Duplicate delivery returns the original authorized result. Failure rolls back every record in
the atomic boundary.

### Events, streams, processors, and projections

The transactional event log retains stable per-stream positions, event identity, causal metadata,
authority, delivery attempts, checkpoint state, and dead-letter evidence. Effect queues wake processors;
the database remains authoritative.

`test.drain()` processes admitted work until the environment reaches a stable quiescent frontier or throws
a diagnostic describing why it cannot. It is not an arbitrary sleep.

Analytical projections may use a deterministic relational representation for semantic tests. That does
not claim ClickHouse performance, engine-specific query behavior, replication, or storage semantics.
Online projections may use an embedded relational or qualified key/value representation; that does not
claim Valkey clustering or Lua parity.

### Scheduling

The environment implements the shared scheduling definition/instance/occurrence algebra. Manual time is
advanced explicitly:

```ts
await test.clock.advance("24h");
await test.drain();
```

Advancement admits every due occurrence according to timezone, overlap, misfire, cancellation, and update
semantics. It does not run callbacks merely because a timer fired. System-clock mode persists next-due
intent and repairs missed wakeups on restart.

### Workflows, Jobs, and Sagas

The embedded runtime may implement durable application semantics over the transactional kernel, including
steps, waits, signals, receipts, compensation, progress, cancellation, and recovery. It does not imitate
Hatchet's API or claim Hatchet operational behavior.

The same logical execution identity and causal attribution cross embedded and deployed implementations.
Tests can interrupt at named durable boundaries and recreate the environment over the same persisted
directory.

### Actors

An embedded actor runtime is appropriate for actor logic, alarms, deterministic message order, and local
state transitions. It is not evidence of distributed cell ownership, placement, rebalance, failover,
checkpoint transport, or fleet lifecycle.

Consumers requiring those guarantees reject the embedded implementation. Celld and deployed actor
qualification remain separate.

### Object storage

The byte engine is not the object-storage contract. Archimancy continues to own:

- store and object identity;
- scoped authorization;
- signed or opaque object intents;
- content-type and size policy;
- completion verification;
- metadata and checksums;
- retention and deletion;
- effect receipts and unknown outcomes.

The embedded implementation never emits a production-style signed URL whose security depends on a network
boundary it does not have. It returns a local opaque intent consumed only by the embedded HTTP/test
gateway and clearly reports `transport: embedded`.

### External capabilities and effects

External capabilities default to denied. Tests explicitly install a deterministic script or delegate to a
real provider:

```ts
const environment = embedded.memory({
  externalEffects: {
    Mail: scripted([
      Mail.send.succeeds({ providerId: "mail-1" }),
    ]),
    StructuredGeneration: scriptedModel({
      responses: [{ output: { summary: "ready" } }],
    }),
  },
});
```

Scripts match typed capability operations, validate input and output schemas, consume in deterministic
order, and produce normal effect receipts. An unmatched effect fails with
`EMBEDDED_EFFECT_UNSCRIPTED`; it never makes a network call accidentally.

Delegating an effect requires an explicit option and preserves the real provider's authority, receipt,
redaction, and unknown-outcome semantics. The plan and evidence record that the run was no longer fully
embedded.

### Identity and authorization

Tests create typed principals, roles, trusted contexts, and authorization versions through
`@archimancy/testing`. Application code sees the same authenticated principal and authority receipt it sees
in production.

There is no magic administrator principal and no test-only bypass of authorization. A helper may make
fixtures concise, but it still creates an explicit admitted identity:

```ts
await test.as(Member.alice).run(async () => {
  await Post.create({ body: "authorized" });
});
```

### Observability

Embedded execution emits the normal OpenTelemetry vocabulary for admission, model operations, events,
processors, schedules, workflows, Jobs, Sagas, actors, effects, and queries. Tests can query semantic
observations:

```ts
expect(test.telemetry.effects({ operation: Mail.send })).toHaveLength(1);
expect(test.telemetry.causalChain(post.id)).toMatchObject({
  principal: Member.alice.id,
});
```

These are projections over real framework telemetry and receipts. They are not a separate hidden
observation database.

## Testing control plane

The testing control plane belongs to `@archimancy/testing`. It is acquired from a test environment and is
not serializable into application handlers.

```ts
interface EmbeddedTestControl {
  readonly clock: EmbeddedClockControl;
  drain(options?: DrainOptions): Promise<DrainReceipt>;
  interrupt(point: InterruptionPoint, policy?: InterruptionPolicy): void;
  fault(fault: EmbeddedFault): FaultLease;
  snapshot(): Promise<RedactedEmbeddedSnapshot>;
  restart(): Promise<void>;
  observations(): EmbeddedObservations;
  close(): Promise<void>;
}
```

### Drain semantics

`drain()` reaches a precisely defined fixed point:

1. every transaction admitted before the drain barrier is terminal;
2. every committed outbox record before the barrier has been published or has a terminal/unknown receipt;
3. every due processor delivery has committed a checkpoint, retry, dead letter, or unknown outcome;
4. every immediately runnable workflow, Job, Saga, signal continuation, actor message, and reconciliation
   attempt is terminal or durably waiting;
5. no scheduled occurrence strictly after the current test clock is admitted;
6. projection frontiers have joined the barrier or expose a typed retention/failure result.

Drain has a bounded operation and step budget. Non-quiescence throws with the remaining work identities,
dependency edges, next retry time, last error, and suggested control action.

### Fault injection

Faults are named semantic boundaries, not arbitrary mutations of private engine state:

- before transaction commit;
- after commit before outbox wakeup;
- after effect dispatch before provider receipt;
- after receipt before framework status commit;
- after checkpoint before acknowledgement;
- during schedule occurrence admission;
- before or after workflow step commit;
- during signal resolution;
- during projection frontier advancement;
- before persisted shutdown.

Provider-specific fault controls may be added behind provider-testing subpaths. Stable application tests use
the semantic boundaries above.

### Snapshots

Snapshots are versioned, bounded, redacted diagnostic artifacts. They may contain logical state,
positions, receipts, schedule state, and trace references. They never contain raw Secret values, external
credentials, signed URLs, unredacted provider receipts, or executable closures.

Restoring a snapshot is a testing operation with schema compatibility checks. It is not a production
backup or migration mechanism.

## Public package and API boundary

One new package is preferred:

```text
@archimancy/runtime-embedded
  provider implementations and environment assembly

@archimancy/runtime-embedded/testing
  provider-author fault and conformance adapters, if needed

@archimancy/testing
  testApplication(), controls, fixtures, assertions, and observation queries
```

The environment package must not become a grab bag of application test helpers. `@archimancy/testing` must
not depend on production provider packages merely to expose common contracts.

The first public surface is intentionally small:

```ts
interface EmbeddedEnvironmentOptions {
  readonly clock?: "manual" | "system";
  readonly seed?: number;
  readonly externalEffects?: EmbeddedExternalEffectScripts;
  readonly limits?: EmbeddedResourceLimits;
}

interface PersistedEmbeddedEnvironmentOptions extends EmbeddedEnvironmentOptions {
  readonly directory: string;
}

export const embedded = {
  memory(options?: EmbeddedEnvironmentOptions): ApplicationEnvironment,
  persisted(options: PersistedEmbeddedEnvironmentOptions): ApplicationEnvironment,
};
```

Users do not individually configure internal databases, queues, receipt stores, and schedulers for the
default environment. Advanced provider authors may compose individual implementations through an
explicit testing subpath, but ordinary users get one coherent transaction and lifecycle authority.

## Integration with profiles and application source

Applications do not import embedded providers in domain modules. A development or test assembly may
select the environment:

```ts title="src/profiles.ts"
application.profile("test", profile => {
  profile.include(embedded.profile());
});
```

`testApplication(Application, { environment })` may supply an ephemeral profile outside application
source for isolated tests. It must still pass ordinary provider resolution and may not override an
explicit non-test binding silently.

Production deployment commands reject embedded bindings unless the user selects an explicitly
development-only execution command. Packaging an application that declares an embedded production
default fails the public-contract gate.

## Security and isolation

1. Every environment instance receives a random internal namespace in addition to any deterministic test
   seed.
2. Memory, filesystem, telemetry, script, and database state are instance-scoped.
3. Persisted directories use an ownership lease and fail closed on concurrent use.
4. Paths are normalized beneath the configured root; traversal and symlink escape are rejected.
5. Global `fs`, clock, randomness, `fetch`, DNS, and process state are never monkey-patched.
6. Network access is denied by default for scripted external capabilities.
7. Secret sources remain opaque and redacted; test Secrets are explicit fixtures with normal authority.
8. Snapshot, error, telemetry, and assertion formatting use the framework's canonical redaction rules.
9. Closing an environment cancels owned work, waits for bounded cleanup, releases leases, and reports
   leaks.
10. Resource and step limits prevent unbounded event, workflow, object, trace, or projection growth in a
    failed test.

## Conformance model

Every provider contract has a shared suite parameterized by a provider factory and its declared
guarantees:

```ts
providerConformance(ModelStoreContract, {
  embedded: () => embeddedProviders.modelStore(),
  postgres: () => livePostgresProvider(),
});
```

The suite separates:

- **semantic conformance:** results, authority, identity, receipts, ordering, retries, cancellation, and
  lifecycle visible through Archimancy;
- **guarantee conformance:** durability, fencing, isolation, restart, and availability claims;
- **provider-specific evidence:** SQL behavior, broker behavior, Kubernetes lifecycle, cloud IAM,
  performance, and operational characteristics.

A differential test executes the same generated application trace against embedded and production
implementations, normalizes provider-specific evidence, and compares the semantic result. Differences are
explicitly allowlisted by guarantee or fail the suite.

The embedded implementation does not become the oracle merely because it is deterministic. The provider
contract and production evidence remain authoritative.

## Evidence and acceptance gates

### Architecture and package gates

1. Application domain code contains no import from `@archimancy/runtime-embedded` or embedded engine
   packages.
2. Engine types do not appear in stable application, graph, plan, receipt, or browser contracts.
3. One environment instance can be created, drained, restarted where applicable, and closed without
   global mutation or leaked handles.
4. Package-consumer tests install only declared dependencies.
5. Browser bundles exclude PGlite Node adapters, filesystem engines, and server-only test controls unless
   the selected browser environment explicitly supports them.

### Transaction and event gates

1. A command commits model mutation, revision, result, event, outbox, and receipt atomically.
2. Failure at every pre-commit boundary leaves none of those records visible.
3. Failure after commit but before wakeup is recovered by `drain()` or restart.
4. Duplicate command and event delivery preserve idempotency.
5. Processor checkpoints never advance past an uncommitted effect or output.
6. Cross-context command keys and results cannot collide or leak.

### Clock and scheduling gates

1. No semantic test relies on wall-clock sleep.
2. Manual advancement preserves timezone, DST, overlap, misfire, and cancellation rules.
3. Persisted mode recovers missed due work after restart.
4. Drain excludes future occurrences and explains remaining delayed work.

### Workflow, Job, Saga, and actor gates

1. Interruptions around every durable boundary recover according to the owning contract.
2. Signal issuance and resolution remain atomic with their event/outbox authority.
3. Unknown external outcomes remain unknown until qualified evidence resolves them.
4. Causal principal and execution principal survive nested managed execution.
5. Actor logic tests pass while the plan clearly reports that distributed fleet guarantees were not
   exercised.

### Storage and workspace gates

1. Binary object content, checksum, range, metadata, retention, and deletion semantics pass shared tests.
2. Object authorization and completion verification remain enforced.
3. Workspace paths cannot escape their isolated root.
4. Snapshot output contains no bytes or Secrets outside declared bounded evidence.

### Observability gates

1. The same semantic span and receipt names appear in embedded and deployed runs.
2. Causal chains join commands, events, processors, workflows, Jobs, Sagas, actors, and effects.
3. Drain failure identifies the exact non-quiescent work without requiring inspection of private tables.
4. Telemetry limits and redaction apply in tests as they do in production.

### Differential qualification gates

At minimum, the following traces run against embedded and maintained production-adjacent providers:

- relational command and rollback;
- event publication and processor retry;
- query snapshot and invalidation;
- projection checkpoint and rebuild;
- schedule update, misfire, cancellation, and restart;
- workflow wait, signal, effect receipt, cancellation, and recovery;
- object upload, verification, read, retention, and delete;
- managed-model desired/status/finalization semantics where the embedded provider is offered.

Provider-specific behavior remains covered by PostgreSQL, NATS, Valkey, ClickHouse, Hatchet, S3/MiniStack,
TypeKro/OrbStack, and live provider suites as applicable.

## Performance budgets

On the maintained CI reference machine, after package build and dependency installation:

- creating a warmed memory environment should target less than 250 ms;
- creating a cold memory environment should target less than 1.5 seconds;
- closing a clean environment should target less than 250 ms;
- one hundred isolated small application tests should not require one hundred engine downloads or global
  process initializations;
- default limits keep total retained telemetry, objects, events, and execution history bounded;
- performance thresholds are tracked as history before they become hard cross-platform gates.

These are product targets, not semantic shortcuts. Parallel tests receive isolated environments and may
share immutable engine code only.

## Migration and consolidation plan

### Phase 0 — Inventory and contract extraction

1. Catalog every existing deterministic provider, fake client, in-memory store, injected transport, and
   local fixture.
2. Assign each to a canonical capability contract and guarantee class.
3. Identify repeated semantic code that belongs in shared provider kernels rather than the embedded
   package.
4. Record provider tests that currently rely on behavior weaker than the public contract.

No existing fixture is deleted until its behavior is represented in the shared conformance suite.

### Phase 1 — Transactional prototype

1. Prototype PGlite with the committed Drizzle and framework migrations.
2. Prove command/model/event/outbox atomicity and restart behavior.
3. Produce the feature-support matrix and actionable unsupported-capability diagnostics.
4. Decide whether PGlite is retained based on evidence, not architectural preference.

### Phase 2 — Environment assembly and testing controls

1. Add `@archimancy/runtime-embedded` with memory and persisted modes.
2. Extend `@archimancy/testing` with `testApplication`, manual clock, drain, fault, restart, snapshot, and
   observation controls.
3. Integrate identity, authorization, scripted effects, and OpenTelemetry.
4. Keep all controls outside application closure hydration.

### Phase 3 — Semantic capability slices

Implement and qualify coherent vertical slices in this order:

1. relational models, commands, transactions, queries, events, and processors;
2. schedules and managed local reconciliation;
3. projections and object storage;
4. workflow, finite Job, and Saga semantics;
5. deterministic actor logic and agent execution;
6. Builder and Start local-preview integration.

A later slice does not block the earlier stable capability if provider requirements and diagnostics are
honest.

### Phase 4 — Differential provider suite

1. Parameterize shared provider conformance.
2. Run semantic traces against embedded and maintained production-adjacent providers.
3. Remove duplicated test fakes only after parity evidence is committed.
4. Publish provider guarantee matrices and known differences.

### Phase 5 — Public promotion

The public environment remains preview until:

- its supported capability matrix is complete and versioned;
- published-package consumers pass in Node and Bun;
- restart, isolation, redaction, leak, and fault gates pass continuously;
- differential provider evidence is green;
- documentation clearly distinguishes embedded, local-service, and deployed truth;
- at least GuestBook and one distributed acceptance application use it without application-source forks.

## Versioning and compatibility

The environment has its own versioned state schema and guarantee descriptor. Stable application source
does not depend on embedded engine versions.

- Patch releases may fix an implementation while preserving semantic output and snapshot readability.
- Minor releases may add capabilities or stronger guarantees.
- A state-schema migration is explicit and interruption-safe.
- A snapshot-format change carries a version and migration or fails before restore.
- Changing the embedded engine is permitted only with differential evidence and persisted-state migration.
- Preview state is not promised as a production backup format.

## Documentation requirements

Public documentation must explain:

1. when to use memory, persisted embedded, local services, and live deployment;
2. the exact guarantee differences;
3. how to write an ordinary application test without provider ceremony;
4. how to advance time, drain work, inject effects, interrupt, restart, and inspect observations;
5. which capabilities are unsupported and how to select a compatible provider;
6. that embedded success does not replace production-provider qualification;
7. how engine dependencies are isolated and licensed;
8. how to migrate from existing hand-built fakes.

The quickstart leads with application behavior, not engine configuration.

## Risks and mitigations

### PGlite diverges from production PostgreSQL

**Mitigation:** qualify the exact SQL surface, preserve PostgreSQL as the production oracle, reject
unsupported guarantees, and keep engine types private.

### The package becomes another monolithic runtime

**Mitigation:** each implementation registers through existing capability contracts; the environment is
only an assembly and testing control plane.

### Determinism hides production races

**Mitigation:** support seeded interleaving and interruption tests, then require service-backed and live
provider gates for distributed claims.

### Embedded adapters duplicate production semantics

**Mitigation:** move receipts, admission, canonical event state, scheduling algebra, and other shared
semantics into provider-independent kernels used by both implementations.

### Dependency convenience increases supply-chain risk

**Mitigation:** apply the reuse selection criteria, pin and audit dependencies, avoid broad plugin
catalogs, and retain only dependencies that remove more complex code than they introduce.

### Developers accidentally deploy embedded providers

**Mitigation:** mark the environment development-only, make guarantee mismatch fail during planning, and
reject it from ordinary production deployment commands.

## Resolved design decisions

1. The public noun is **embedded environment**, not mock cloud, fake infrastructure, or memory target.
2. One package with memory and persisted modes is preferred over a package per capability.
3. PGlite is the preferred transactional prototype, not an unquestioned permanent dependency.
4. Effect wakeups are not authoritative event or scheduling state.
5. An embedded object byte engine does not own object authorization or receipt semantics.
6. TanStack AI remains the conversation/tool protocol; deterministic AI is only a provider adapter.
7. Kubernetes and AWS receive plan fixtures and real local/live tests, not falsely conforming in-memory
   infrastructure providers.
8. Test controls stay in `@archimancy/testing` and never hydrate into production closures.
9. Embedded providers publish weaker guarantees and cannot satisfy stronger consumers.
10. Preview work may consolidate existing deterministic providers during v0.9, but stable public promotion
    requires explicit evidence and does not silently expand the frozen v0.9 release bar.

## Acceptance statement

This RFP is successful when an application developer can run meaningful Archimancy behavior with one
embedded environment selection, use the same domain source and callable handles as production, control
time and failure deterministically, inspect normal receipts and traces, restart local persisted state, and
receive a precise error whenever the requested guarantee requires a real service or distributed provider.

The implementation is successful only if it removes bespoke fake code, increases semantic fidelity, and
strengthens—not replaces—the production-provider evidence pyramid.
