# RFP: Effect-Native Application API

**Status:** Proposed; implementation-ready design, non-blocking preview for v0.9

**Audience:** Archimancy maintainers, Effect users, compiler and runtime owners, provider authors,
`@archimancy/testing` maintainers, and application developers

**Target:** Preview may land after the prototype gates in this RFP; stable promotion is independent of the
frozen v0.9 release bar

**Depends on:** Callable Archimancy handles, typed provider bindings, application admission, causal identity,
OpenTelemetry propagation, closure discovery and serialization, and the shared receipt/fencing/unknown-
outcome contract

**Coordinates with:**

- [v0.9 Manifesto](./manifesto-v09-semantic-completion-and-1.0-readiness.md)
- [Effect Receipts, Fencing, and Unknown Outcomes](./rfp-v09-effect-receipts-fencing-and-unknown-outcomes.md)
- [Profiles and Concrete Provider Bindings](./rfp-v09-profiles-and-concrete-provider-bindings.md)
- [Embedded Reference Environment](./rfp-v09-embedded-reference-environment.md)
- [Finite Jobs](./rfp-v09-finite-jobs.md)
- [Saga Coordination](./rfp-v09-saga-coordination.md)
- [Scheduling Semantics and Convergence](./rfp-v09-scheduling-semantics-and-convergence.md)

## Executive summary

Archimancy should offer a native Effect authoring experience for developers who want typed failure channels,
structured concurrency, interruption, scoped local resources, deterministic time, and Layer integration.
It should not require every developer to use Effect and must not introduce another application model,
provider resolver, workflow engine, retry authority, schema system, or lifecycle authority.

The Promise and Effect APIs are two execution views of the same callable Archimancy handle:

```ts
const post = await Post.create({ body: "Hello" });
```

```ts
const post = yield* Post.create.effect({ body: "Hello" });
```

Both calls carry the same operation identity, input and output schemas, authority, admission, causal
context, idempotency, receipt, tracing, selected provider, and durable effect semantics. The Effect view
changes composition and local execution ergonomics; it does not change what the operation means.

Effect-returning callbacks are equally natural:

```ts
Post.on.create("index-post", event =>
  Effect.gen(function* () {
    yield* SearchIndex.upsert.effect({
      id: event.value.id,
      body: event.value.body,
    });

    yield* Audit.record.effect({
      action: "post.created",
      subject: event.value.id,
    });
  }),
);
```

The application does not repeat provider Layers, convert domain errors to exceptions, wrap every Promise
manually, or use a separate Effect-specific model declaration.

The implementation lives primarily in `@archimancy/effect`. The core framework retains a small execution-
adapter seam and ordinary Promise-first APIs. A prototype must prove that Promise-only applications do not
install, bundle, or hydrate Effect accidentally and that ComponentizeJS/WASM handlers remain within
explicit bundle and runtime compatibility budgets.

## Thesis

Effect and Archimancy operate at different but complementary layers:

```text
Archimancy
  application identity, authority, provider selection, durable execution,
  receipts, fencing, schedules, workflows, Jobs, Sagas, actors, lifecycle

Effect
  local program composition, typed failures, structured concurrency,
  interruption, resource scope, deterministic process time, runtime services
```

The integration is successful when Effect makes ordinary Archimancy programs easier to compose without
moving an Archimancy semantic decision into Effect.

The governing principle is:

> Promise and Effect APIs are two execution views of the same typed Archimancy handle. They never create
> separate models, providers, identities, receipts, retry policies, or lifecycle authorities.

## Problem statement

### Manual Promise conversion loses useful semantics

Effect users can already wrap Promise calls:

```ts
yield* Effect.tryPromise(() => Post.create(input));
```

That is repetitive and often wrong. A generic wrapper does not know:

- the declared domain error union;
- whether cancellation can reach the provider;
- whether a timeout means failure, cancellation, or unknown outcome;
- which retry policies are safe;
- the Archimancy operation identity and receipt;
- whether admission occurred before interruption;
- how causal and OpenTelemetry context should propagate.

### A second service graph would conflict with Archimancy DI

Effect Layers are excellent for runtime services. Archimancy provider bindings already select implementations,
credentials, deployment contributors, lifecycle, maturity, and physical infrastructure. Asking developers
to bind the same database, mail provider, actor runtime, or workflow engine in both systems creates two
authorities and incoherent plans.

### Process-local Effect semantics can be mistaken for durable semantics

Effect retry, fibers, scopes, schedules, and interruption are process-local tools. Archimancy Jobs,
workflows, Sagas, schedules, actors, finalizers, receipts, and unknown outcomes survive or reason about
distributed interruption.

An unconstrained integration could accidentally:

- retry an external charge whose first result is unknown;
- detach a fiber that is lost when a handler exits;
- use a scope finalizer as if it were durable compensation;
- schedule an in-process timer where a persisted occurrence is required;
- replace a provider-selected capability with a process-local Effect service;
- erase declared domain errors into generic defects.

### Making Effect mandatory would damage the default experience

The callback-first Promise API is concise, idiomatic TypeScript, friendly to TanStack Start, and appropriate
for most application developers. Native Effect support should improve the framework for Effect users
without making Effect vocabulary, types, dependencies, bundle size, or runtime behavior mandatory for
everyone else.

## Goals

1. Let every qualified callable Archimancy handle expose an Effect-native invocation with full typing.
2. Let supported callbacks return either ordinary values/Promises or Effect programs.
3. Preserve one handle identity and one admission/effect/receipt pipeline across both invocation views.
4. Map declared domain failures, authorization denial, cancellation, provider failure, and unknown outcomes
   into distinct typed Effect channels.
5. Propagate Effect interruption into Archimancy cancellation only where the owning contract permits it.
6. Derive Effect runtime services from already-resolved Archimancy provider bindings.
7. Permit bounded structured concurrency inside managed executions without creating detached durable work.
8. Integrate Effect time and test utilities with the embedded reference environment.
9. Preserve causal identity, authority receipts, tracing, and redaction across the boundary.
10. Keep Effect optional, isolated, tree-shakeable, and absent from Promise-only browser/WASM artifacts.

## Non-goals

- Replacing the Promise/callback-first API.
- Requiring Effect for application, provider, Start, React, CLI, or testing consumers.
- Replacing ArkType, Drizzle, JSON Schema, WIT schemas, or Archimancy error schemas with Effect Schema.
- Using Effect Context or Layers to select deployment providers or infrastructure.
- Replacing workflows, Jobs, Sagas, processors, actors, schedules, reconciliation, or durable signals with
  fibers, schedules, queues, scopes, or refs.
- Claiming that process interruption cancels an already accepted external effect.
- Permitting generic Effect retry to override an Archimancy effect contract.
- Hydrating arbitrary Effect services into serializable closures.
- Adding an `app.effect()`, `app.operation()`, or separate Effect model registrar.
- Making dual Promise/Effect values whose evaluation semantics depend on how the result is consumed.

## Normative decisions

1. Promise invocation remains canonical and stable.
2. Effect invocation is a view of the same branded callable handle.
3. A call is never simultaneously a Promise and an Effect.
4. The preferred syntax is `Handle.effect(input)` when optional dependency isolation and tree-shaking pass
   the prototype gates.
5. If `.effect` cannot be implemented without loading Effect into Promise-only artifacts, the canonical
   fallback is an explicit `asEffect(Handle)(input)` adapter from `@archimancy/effect`.
6. Both syntaxes, if supplied, must share exactly one implementation adapter and semantic contract.
7. Effect-returning handler support is optional-package functionality and must not loosen the core handler
   result type to `unknown`.
8. Archimancy provider bindings remain the sole implementation and infrastructure selection authority.
9. Generated Effect Layers expose resolved runtime bindings only; they cannot replace provider selection.
10. Effect interruption requests cancellation but never proves provider cancellation or effect absence.
11. Effect retry may repeat pure/local computation. Managed effects follow their Archimancy retry and receipt
    contract.
12. Effect Scope owns process-local resources only. Durable cleanup remains with the owning Archimancy
    primitive.
13. Bounded structured child fibers must join, cancel, or commit a durable continuation before a managed
    invocation terminates.
14. Detached fibers are rejected in stable managed closures unless an explicitly process-local provider
    contract allows them.
15. Effect Clock is usable for process-local and test time. Durable schedules continue to use the canonical
    scheduling definition/instance/occurrence protocol.
16. Declared domain errors remain typed data. Defects, interruption, cancellation, and unknown outcomes are
    not conflated.
17. Effect-native execution emits the same Archimancy receipts and semantic OpenTelemetry spans as Promise
    execution.
18. Application code does not receive provider credentials, deployment resources, Alchemy services, or
    TypeKro clients through Effect Context.
19. Effect engine types never enter the canonical application graph, `ApplicationPlan`, persisted receipt,
    browser protocol, workflow history, or WIT boundary.
20. Promise and Effect differential conformance is release evidence for every promoted handle family.

## Public package boundary

The preferred package structure is:

```text
@archimancy/effect
  handle adapters
  Effect-returning callback adapters
  typed error mapping
  generated/runtime Layer bridge
  interruption and trace propagation

@archimancy/effect/testing
  Effect-native test helpers and TestClock bridge

@archimancy/archimancy
  small provider-independent execution adapter seam
  Promise-first handle contracts

@archimancy/runtime-embedded
  embedded implementations; may use Effect internally

@archimancy/testing
  framework-neutral application test controls
```

`@archimancy/effect` owns the dependency on Effect. Core packages must not expose declarations that require
consumers to install Effect merely to typecheck Promise-only code.

The package may use module augmentation only if:

- importing `@archimancy/effect` is sufficient for accurate `.effect` types;
- runtime registration is explicit or otherwise free of surprising global mutation;
- multiple copies or versions cannot install conflicting adapters;
- server, browser, worker, and WASM bundlers preserve the same behavior;
- not importing the package leaves Promise handles and bundles unchanged.

An implementation that depends on a fragile global monkey patch fails the prototype gate.

## Handle surface

### Callable models and commands

```ts
const createPost = Post.create.effect({
  body: "Hello",
});

// Effect.Effect<PostSnapshot, PostCreateError | AdmissionError | EffectOutcomeUnknown, ApplicationRuntime>
```

Model update, delete, action, and command handles use the same shape:

```ts
yield* Post.update.effect(post.id, {
  revision: post.revision,
  body: "Revised",
});

yield* Post.publish.effect({ postId: post.id });
```

The adapter retains the operation's schema-derived success and declared error unions. It does not reduce
all failures to `Error`.

### Queries and views

```ts
const timeline = yield* HomeTimeline.effect({ memberId });
const document = yield* DocumentById.effect({ documentId });
```

One-time query semantics remain one-time. Live view subscription is separately explicit:

```ts
const snapshot = yield* Timeline.effect(input);
const subscription = yield* Timeline.subscribe.effect(input);
```

The Effect view may model subscription lifetime with Scope, but cursor authority, resumption, visibility,
and reset semantics remain Archimancy contracts.

### Capability methods

```ts
yield* Mail.send.effect({
  to: member.email,
  template: "welcome",
});
```

Capability method metadata supplies the typed effect contract. Provider-specific clients do not become
Effect services visible to application code.

### Workflows, Jobs, Sagas, and agents

Existing callable handles receive Effect views:

```ts
const result = yield* PublishWorkflow.effect(input, { timeout: "30s" });
const run = yield* PublishWorkflow.start.effect(input);
const job = yield* RebuildTimeline.start.effect(input);
```

`start.effect` admits durable work and returns its existing typed reference. It does not fork a local fiber.
Awaiting a durable result remains bounded or explicitly durable according to the owning API.

### Effect adapter fallback

If `.effect` fails dependency-isolation gates, the exact fallback is:

```ts
import { asEffect } from "@archimancy/effect";

const createPost = asEffect(Post.create);
const homeTimeline = asEffect(HomeTimeline);

const program = Effect.gen(function* () {
  const post = yield* createPost({ body: "Hello" });
  return yield* homeTimeline({ memberId: post.authorId });
});
```

`asEffect` accepts only branded Archimancy handles. It does not become a generic Promise wrapper.

## Handler authoring

### Promise handlers remain unchanged

```ts
Post.on.create("notify", async event => {
  await Mail.send({
    to: event.value.authorEmail,
    template: "post-created",
  });
});
```

### Effect handlers

The ideal direct form is:

```ts
Post.on.create("notify", event =>
  Effect.gen(function* () {
    yield* Mail.send.effect({
      to: event.value.authorEmail,
      template: "post-created",
    });
  }),
);
```

The compiler recognizes the returned program through the registered Effect execution adapter, validates
closure capture normally, and runs it inside the same admitted handler envelope.

If direct return typing cannot remain optional and sound, the fallback is an explicit companion adapter:

```ts
import { effectHandler } from "@archimancy/effect";

Post.on.create("notify", effectHandler(event =>
  Effect.gen(function* () {
    yield* Mail.send.effect({
      to: event.value.authorEmail,
      template: "post-created",
    });
  }),
));
```

`effectHandler` is preferable to weakening core handler typing, hidden package side effects, or separate
`Post.on.createEffect(...)` vocabulary.

### Handler result protocol

Core may expose a small, versioned structural execution protocol:

```ts
interface ApplicationManagedExecution<T> {
  readonly protocol: "archimancy.managed-execution/v1";
  readonly adapter: string;
  run(context: ApplicationExecutionContext): Promise<T>;
}
```

`@archimancy/effect` converts an Effect program into this protocol at the handler boundary. The protocol
does not expose Effect types, services, fibers, causes, or Layers in serialized application metadata.

The prototype must prove that this wrapper preserves laziness, typed error metadata, cancellation, closure
discovery, source attribution, and bundle isolation.

## Execution semantics

### Laziness and admission

Effect construction is lazy. Archimancy admission occurs when the program is executed, not when the Effect
value is constructed.

```ts
const create = Post.create.effect(input); // no mutation or admission yet
const post = yield* create;               // admitted and executed here
```

Promise invocation keeps its existing semantics. The implementation must never return a hybrid value that
executes eagerly as a Promise in some contexts and lazily as an Effect in others.

### Runtime environment

Every managed Effect runs with:

- the admitted principal and trusted context;
- causal execution and principal identity;
- operation/effect identity and attempt identity;
- deadline and cancellation signal;
- selected capability bindings;
- semantic tracing context;
- bounded runtime limits;
- the adapter services required to call Archimancy handles.

It does not receive deployment credentials, Alchemy state, TypeKro context, arbitrary provider clients, or
ambient application capabilities that were not declared.

### Completion

The invocation completes only when:

- the Effect succeeds or fails through a classified channel;
- all scoped children are complete;
- every durable intent committed by the invocation has an allowed receipt state;
- no prohibited detached fiber remains;
- status/checkpoint/result commit passes the owning fence.

Local scope completion does not imply that an accepted external effect has completed.

## Error and cause mapping

### Public error algebra

The Effect view preserves a typed union broadly shaped as:

```ts
type ApplicationEffectError<TDeclared> =
  | TDeclared
  | ApplicationAdmissionError
  | ApplicationAuthorizationError
  | ApplicationValidationError
  | ApplicationProviderError
  | ApplicationCancellation
  | ApplicationEffectOutcomeUnknown;
```

Not every handle admits every member. Generated types narrow the union from the handle contract.

### Mapping rules

1. Declared domain errors remain their declared tagged/schema values.
2. Input/output validation failures remain framework validation errors.
3. Authorization denial is not a defect.
4. Provider-declared retryable and terminal failures remain distinct.
5. Interruption before admission returns interruption without an effect receipt.
6. Interruption after admission consults the operation's cancellation and observation contract.
7. If provider acceptance cannot be disproven, the result is `ApplicationEffectOutcomeUnknown`.
8. Unexpected implementation exceptions become defects with redacted diagnostics and trace identity.
9. Effect defects cannot be serialized as declared domain failures.
10. Cause rendering preserves parallel/sequential structure only in bounded diagnostic form; persisted
    receipts retain the canonical Archimancy error descriptor.

The adapter never turns `unknown` into a retryable generic error.

## Retry ownership

Effect retry is allowed for:

- pure computation;
- deterministic validation;
- local reads explicitly classified as repeatable;
- capability calls whose Archimancy effect contract authorizes retry under the same logical identity;
- operations whose observer has proved absence.

Effect retry is not automatically allowed for arbitrary managed external effects:

```ts
// Rejected or governed by the handle's effect contract.
Mail.send.effect(input).pipe(
  Effect.retry(Schedule.exponential("1 second")),
);
```

The integration may attach a retry guard to managed handle Effects. When a user applies an incompatible
generic retry combinator, runtime admission fails with `EFFECT_RETRY_POLICY_CONFLICT` before repeating the
effect.

The ergonomic safe path remains:

```ts
yield* Mail.send.effect(input);
```

The selected provider and owning managed execution apply the declared retry, receipt, observation, and
unknown-outcome contract.

## Interruption and cancellation

Effect interruption is a request to stop local execution. Its mapping depends on operation phase:

```text
before admission
  -> interrupt locally; no durable invocation exists

admitted, not dispatched
  -> request framework cancellation; commit cancellation when absence is proven

dispatched or accepted
  -> invoke provider cancellation only if supported
  -> observe receipt
  -> cancelled, completed, failed, pending, or unknown
```

The Effect fiber does not report a clean interrupt while a managed effect remains ambiguously accepted.
It returns or records the typed unknown/pending state required by the operation contract.

Application deadlines are propagated into Effect runtime interruption. A shorter Effect timeout may
request cancellation, but it cannot change the durable operation's declared timeout or evidence semantics.

## Structured concurrency

Effect structured concurrency is supported inside the owning managed execution:

```ts
yield* Effect.all(
  members.map(member => NotifyMember.effect({ memberId: member.id })),
  { concurrency: 8 },
);
```

The handler deadline, provider concurrency contract, authority scope, and effect receipt limits remain
enforced. Parallel results preserve stable input/result association; receipt and trace ordering does not
pretend execution was serial.

The following are not durable work:

- `Effect.fork` after the parent scope closes;
- daemon/background fibers;
- process-local queues and schedules;
- fibers retained in module globals.

Work that must outlive the invocation uses a Job, workflow, Saga, actor, schedule, event processor, or
managed reconciliation primitive. The compiler/runtime rejects known detached-fiber patterns in stable
managed closures and fails close if unjoined owned fibers remain at completion.

## Scope and resource lifecycle

Effect Scope is authoritative for process-local resources such as:

- temporary files;
- an HTTP response body;
- a local client connection borrowed for one invocation;
- an embedded test environment;
- a subscription tied to a component/request lifetime.

It is not authoritative for:

- Kubernetes finalizers;
- cloud resource deletion;
- object retention;
- workflow compensation;
- Saga compensation;
- actor drain/checkpoint;
- Job cancellation;
- durable subscription ownership;
- provider migration.

Provider authors may use `acquireRelease` internally, but release failure after external acceptance is
classified through the provider effect and lifecycle contract rather than discarded as a local finalizer
defect.

## Clock and scheduling

Effect Clock supplies local time to an Effect program and integrates with deterministic tests. Archimancy
continues to distinguish:

- process-local sleep;
- durable workflow wait;
- Job schedule;
- workflow schedule;
- actor alarm;
- processor convergence schedule;
- reconcile next-due intent.

```ts
yield* Effect.sleep("100 millis");
```

is bounded process-local waiting. It is not durable unless it occurs inside an owning durable runtime that
explicitly intercepts and records that operation under its deterministic execution contract.

The embedded environment bridges its manual clock to Effect's clock and Archimancy's canonical occurrence
authority. Advancing time admits persisted occurrences; it does not merely flush JS timers.

## Layers and dependency injection

### Provider selection remains in Archimancy

```ts
application.provide(Mail, Mail.postmark({
  apiKey: secret.env("POSTMARK_API_KEY"),
}));
```

This binding owns provider implementation, Secret source, deployment contribution, maturity, and plan.
The developer does not repeat it as an Effect Layer.

### Generated runtime Layer

`@archimancy/effect` may expose a Layer derived from an already-resolved application environment:

```ts
const layer = Application.effectLayer(environment);

await Effect.runPromise(
  program.pipe(Effect.provide(layer)),
);
```

The Layer supplies adapters for authorized Archimancy handles, execution context, tracing, and testing clock.
It contains no provider-selection policy.

### Application-owned Effect services

An application may define ordinary private Effect services for pure or process-local implementation code.
Those services do not become Archimancy capabilities, deployment requirements, serializable handles, or
transitive authority automatically.

When an Effect service is genuinely needed by a serializable managed callback, it must be:

1. captured as serializable immutable data;
2. supplied by a declared Archimancy capability/provider adapter; or
3. rejected with a source-attributed missing-runtime-service diagnostic.

The compiler never serializes a live Layer, Context, client, fiber, scope, or Secret value.

## Transactions

Effect composition does not widen an Archimancy transaction boundary:

```ts
yield* transaction.effect(function* () {
  const post = yield* Post.create.effect(input);
  yield* Account.update.effect(accountId, { postCount: account.postCount + 1 });
  return post;
});
```

Only models and effects admitted by the transaction contract may participate. Parallel fibers inside a
transaction are rejected unless the provider proves compatible connection/context semantics and stable
commit ordering.

Effect failure rolls back the transaction when it occurs before commit. Interruption after commit follows
receipt/unknown-outcome rules and never reports rollback merely because the local fiber was interrupted.

## Schema authority

Effect Schema is not introduced as another public schema requirement. Archimancy continues to use its
accepted ArkType, Drizzle, structural JSON Schema, and provider schema boundaries.

Effect error/value types are derived from those contracts. Advanced users may adapt an Effect Schema
inside implementation code, but application graph serialization and generated CRDs do not depend on it.

This preserves one definition of model and operation data.

## Observability and causality

Effect-native execution emits the same semantic telemetry as Promise execution:

- application and operation identity;
- causal execution and principal;
- admitted authority receipt;
- provider implementation;
- logical effect and attempt identity;
- receipt phase and guarantee class;
- cancellation/interruption/unknown outcome;
- workflow, Job, Saga, actor, processor, or reconciler owner;
- bounded structured-concurrency relationships.

Effect spans may enrich local composition, but they remain children of the canonical Archimancy semantic
span. Fiber-local trace context propagates through handle invocation and back into durable execution
metadata where permitted.

No high-cardinality fiber IDs, raw Causes, Secret values, inputs, or provider receipts enter metric labels.

## Compiler and closure serialization

The compiler must understand Effect-native handlers without treating Effect internals as application
graph state.

### Closure discovery

- imported and module-local helpers are discovered under the same rules as Promise handlers;
- branded Archimancy handles called through `.effect` retain canonical handle identity;
- direct and transitive helper collisions fail closed;
- Layers, runtime clients, scopes, and live services cannot be captured;
- immutable serializable configuration remains allowed;
- unsupported Effect combinators produce source-attributed diagnostics rather than runtime traps.

### Generated metadata

Compiler output records:

- handler identity;
- execution adapter identity and version;
- required Archimancy handles/capabilities;
- declared error schema;
- interruption/cancellation envelope;
- bundle digest and Effect compatibility version.

It does not serialize the Effect AST, Layer graph, runtime instance, fiber state, or library objects into
the canonical application graph.

### WASM and ComponentizeJS

Effect-native WASM support is independently qualified. A Node-native Effect handler being valid does not
imply that the same bundle is suitable for ComponentizeJS/Wasmtime.

The compiler reports one of:

```text
effectRuntime: native
effectRuntime: componentized-qualified
effectRuntime: unsupported-for-selected-host
```

Unsupported host/runtime combinations fail before deployment with the responsible import or combinator.
They do not silently fall back to Node or ship an unbounded component.

## Bundle and dependency budgets

The prototype records cold and incremental bundle size for:

1. a Promise-only minimal handler;
2. the same handler with `@archimancy/effect` installed but unused;
3. a minimal Effect-native handler;
4. an Effect-native handler using structured concurrency and typed errors;
5. native Node and ComponentizeJS outputs.

Normative gates:

- installing but not importing `@archimancy/effect` changes no generated artifact;
- importing Promise-only Archimancy APIs does not include Effect;
- the Effect adapter imports focused modules rather than an umbrella browser/server/runtime package;
- authored schemas are normalized once and are not reconstructed per invocation;
- a bundle-size ceiling and regression history are committed before stable promotion;
- cold-start and memory overhead are measured rather than inferred from package size.

If `.effect` forces Effect into Promise-only output, `.effect` is rejected in favor of the explicit
`asEffect` adapter.

## Embedded environment integration

The [Embedded Reference Environment](./rfp-v09-embedded-reference-environment.md) is the first maintained
consumer of the Effect-native runtime seam.

```ts
const test = await testApplication(Application, {
  environment: embedded.memory({ clock: "manual", seed: 42 }),
});

await test.runEffect(
  Effect.gen(function* () {
    yield* PublishPost.effect(input);
    yield* Effect.sleep("24 hours");
    return yield* HomeTimeline.effect({ memberId: input.authorId });
  }),
);
```

`test.runEffect` supplies the environment's admitted identity, manual clock, generated application Layer,
telemetry, limits, and cleanup Scope. `test.clock.advance(...)` remains available to framework-neutral
tests. Neither path bypasses `test.drain()` or durable occurrence semantics.

Fault injection targets named Archimancy semantic boundaries. Effect-specific tests may additionally target
fiber interruption and scoped release, but those do not replace provider interruption evidence.

## Browser, React, and TanStack Start

The Effect package may be used in server functions, loaders, actions, and application services. Existing
React and TanStack Start hooks remain Promise/client-store oriented unless a separate thin adapter proves
material value.

The initial RFP does not add Effect-specific React hooks. Browser components may run an Effect program
through an explicitly scoped runtime, but live-query hydration, command mutation, SSE resumption, and
cache ownership remain with existing Archimancy/TanStack integration.

The browser bundle gate excludes server providers, deployment code, credentials, PGlite Node adapters,
and other runtime-only dependencies.

## Provider authoring

Provider authors may implement capability operations with Effect internally:

```ts
const send = defineCapabilityMethod({
  effect: MailSendEffect,
  invoke: input => Effect.gen(function* () {
    const client = yield* PostmarkClient;
    return yield* client.send(input);
  }),
  observe: receipt => Effect.gen(function* () {
    const client = yield* PostmarkClient;
    return yield* client.observe(receipt);
  }),
});
```

Provider implementation style is private. The capability's public Promise and Effect handles remain the
same whether a provider is authored with Promise, Effect, an SDK, or another internal abstraction.

Provider Layers may acquire clients and local resources. Archimancy still owns provider identity, config and
Secret provenance, deployment contributor, maturity, evidence, and lifecycle.

## Security model

1. Effect Context never grants undeclared application capabilities.
2. Generated Layers expose only the capabilities authorized for the current execution family.
3. Provider clients and credentials remain behind provider boundaries.
4. Fiber-local data is not trusted identity unless derived from admitted framework context.
5. Interruption cannot bypass status, checkpoint, transaction, or finalizer fences.
6. Cause rendering, traces, logs, and test snapshots use canonical redaction.
7. Layer memoization cannot share principal-scoped or Secret-bearing state across incompatible contexts.
8. Test services and deterministic providers are rejected from production bindings unless separately
   qualified.
9. Runtime adapter identity and version are included in artifact provenance.
10. Dynamic arbitrary Effect service lookup is denied inside stable serializable closures.

## Conformance

Every promoted handle family runs Promise/Effect differential tests:

```ts
await runHandleConformance({
  promise: () => Post.create(input),
  effect: () => Effect.runPromise(Post.create.effect(input)),
});
```

The comparison covers:

- output and declared error values;
- admission and authorization;
- validation;
- logical operation/effect identity;
- idempotency scope;
- receipt transitions;
- causal principal/execution lineage;
- emitted events and model revisions;
- tracing;
- cancellation before and after admission;
- provider failure and unknown outcome;
- deadline behavior;
- cleanup and leaked work.

Provider-specific evidence is normalized but not discarded. The Effect implementation does not become a
separate provider conformance oracle.

## Prototype gates

No stable public API is frozen until a focused prototype proves:

1. One branded model handle exposes accurately typed Promise and Effect views.
2. The two views produce identical admission, result, receipt, event, revision, and telemetry evidence.
3. Declared domain errors appear in the Effect error channel without generic `Error` erasure.
4. Cancellation before admission and unknown outcome after dispatch remain distinct.
5. The selected `.effect` implementation does not bundle Effect into an unused Promise-only application.
6. If module augmentation is used, two package copies and unsupported versions fail deterministically.
7. An Effect-returning event handler compiles through a thin imported helper graph.
8. Closure discovery rejects captured Layers, clients, scopes, and runtime instances.
9. One componentized handler succeeds through ComponentizeJS/WIT/Wasmtime, or the host is explicitly
   classified unsupported with measured evidence.
10. Structured child fibers join or cancel before handler completion.
11. A detached child is rejected or reported as leaked work.
12. A generic retry cannot repeat an effect with an unresolved outcome.
13. The generated application Layer reflects selected providers without becoming a second resolver.
14. The embedded manual clock controls Effect time and durable schedule admission consistently.

The prototype report compares:

- core-required Effect dependency;
- optional peer plus `.effect` module augmentation;
- explicit `asEffect(handle)` adapter;
- direct Effect handler return;
- explicit `effectHandler(...)` wrapper.

The selected mechanisms are justified by developer experience, typing, runtime isolation, tree-shaking,
closure serialization, browser compatibility, and WASM cost.

## Acceptance gates

### Public API and typing

1. Published-package consumers use model, query, capability, workflow, Job, and agent Effect handles with
   no casts.
2. Error channels retain declared unions and framework outcomes.
3. Promise-only consumers compile without Effect installed when the selected dependency architecture
   promises that isolation.
4. Effect-native users receive source-visible diagnostics for unsupported handles or hosts.
5. No second model, operation, query, workflow, provider, or schema registrar is introduced.

### Runtime semantics

1. Promise and Effect paths share one invocation adapter below syntax.
2. Idempotency, context scope, authority version, and causal lineage are identical.
3. Interruption maps through operation-phase-aware cancellation.
4. Unknown external outcomes cannot be retried accidentally.
5. Scoped cleanup completes before invocation teardown without impersonating durable cleanup.
6. Structured concurrency obeys deadline and maximum-concurrency limits.
7. No owned fibers or local resources leak after success, failure, interruption, or timeout.

### Durable execution

1. Workflow and Job start Effects admit durable work rather than fork local fibers.
2. Effect failure before transaction commit rolls back authoritative state.
3. Effect interruption after commit preserves receipts and recovery work.
4. Saga compensation and workflow recovery remain owned by their durable runtimes.
5. Schedule and sleep semantics remain explicitly distinguishable in source, plans, traces, and tests.

### Compiler and host

1. Direct and helper-mediated `.effect` calls retain canonical handle dependencies.
2. Generated metadata contains adapter identity but no live Effect objects.
3. Promise-only bundle ceilings do not regress.
4. Effect-native native and componentized bundle ceilings are measured and ratcheted.
5. Unsupported Effect imports/combinators fail before deployment with actionable source attribution.
6. Browser builds exclude server and deployment dependencies.

### Layer and provider resolution

1. Generated Layers expose exactly the selected runtime capabilities.
2. Effect Context cannot override provider implementation identity.
3. Profiles remain the optional assembly selector.
4. Secret and config bindings remain opaque until their authorized provider boundary.
5. Layer acquisition/release preserves provider lifecycle and telemetry.

### Observability

1. Promise and Effect spans share names and semantic attributes.
2. Fiber relationships are visible as bounded child execution evidence.
3. Causal principal survives nested Promise-to-Effect and Effect-to-Promise calls.
4. Cancellation, defect, declared failure, provider failure, and unknown outcome are distinguishable.
5. No Cause, context service, Secret, or high-cardinality fiber identity leaks into public metrics.

## Performance and size evidence

Before stable promotion, continuous evidence records:

- install size and dependency graph;
- cold import cost;
- Promise-only bundle delta;
- Effect-native native bundle size;
- Effect-native component size;
- cold and warm invocation latency;
- peak memory under bounded fiber concurrency;
- structured cancellation latency;
- embedded TestClock/drain throughput.

The RFP does not set universal numerical ceilings before the prototype establishes a baseline. It requires
ratcheted ceilings before stable promotion and forbids hiding regressions by excluding Effect artifacts from
the release scorecard.

## Migration and compatibility

The Effect-native surface is additive. Existing Promise handlers and handles do not change behavior,
return types, admission timing, or error semantics.

- Installing `@archimancy/effect` does not rewrite application source.
- Removing it leaves Promise source valid after Effect-specific modules are removed.
- Effect adapter identity and compatibility version are embedded in compiled artifact provenance.
- Persisted application state is independent of whether an invocation used Promise or Effect syntax.
- Workflow history and effect receipts record canonical operation identity, not source syntax.
- An incompatible Effect/runtime version fails at build or startup before handling work.
- Preview syntax may change until the prototype and type-consumer gates freeze it.

## Implementation sequence

### Phase 0 — Prototype the optional boundary

1. Implement one model create handle with Promise and candidate Effect views.
2. Compare `.effect` module augmentation with `asEffect(handle)`.
3. Prove direct Effect handler return or select `effectHandler(...)` explicitly.
4. Record native, browser, and componentized dependency/bundle behavior.
5. Select the smallest sound core execution protocol.

### Phase 1 — Invocation and error kernel

1. Add the versioned adapter seam.
2. Map typed success, declared errors, cancellation, provider failure, defects, and unknown outcomes.
3. Preserve admission, receipts, causality, and OpenTelemetry.
4. Add Promise/Effect differential conformance helpers.

### Phase 2 — Core handle families

Implement in order:

1. model create/update/delete/actions/commands;
2. one-time queries and live-view subscriptions;
3. capability methods;
4. workflow, Job, Saga, and agent call/start handles;
5. object and stream operations where their lifetime semantics are explicit.

### Phase 3 — Handler execution

1. Support Effect-returning event and processor handlers.
2. Extend to workflow tasks, Jobs, reconcilers, commands, and agents.
3. Enforce structured concurrency and reject detached execution.
4. Qualify compiler discovery, source attribution, and host compatibility.

### Phase 4 — Layers and embedded testing

1. Generate runtime Layers from resolved bindings.
2. Integrate embedded manual clock, interruption, drain, and observations.
3. Add Effect-native provider-authoring utilities without changing public capability handles.
4. Exercise GuestBook and one distributed acceptance application without Promise/Effect source forks.

### Phase 5 — Promotion

1. Publish compatibility and supported-host matrices.
2. Ratchet dependency, bundle, cold-start, memory, and cancellation budgets.
3. Complete published-package, browser, Node, Bun, and qualified WASM evidence.
4. Promote only the handle and handler families that pass the complete gates.

## Risks and mitigations

### Two competing frameworks emerge

**Mitigation:** one canonical graph, handle, provider binding, receipt, plan, and lifecycle; Effect is only
an execution view.

### Elegant `.effect` syntax makes Effect mandatory

**Mitigation:** prototype optional dependency isolation first; fall back to `asEffect(handle)` when the
syntax cannot tree-shake cleanly.

### Users apply unsafe generic retries

**Mitigation:** managed handles retain effect-contract retry guards and explicit unknown outcomes.

### Fibers masquerade as durable execution

**Mitigation:** reject detached work, make durable start handles explicit, and distinguish process sleeps
from durable waits.

### Effect Context bypasses capability authority

**Mitigation:** generated Layers expose resolved bindings only; arbitrary service capture is rejected.

### Closure bundles become too large for WASM

**Mitigation:** focused imports, normalized schemas, measured bundle ceilings, qualified host matrix, and
no fallback that changes execution hosts silently.

### Error Causes leak or lose domain fidelity

**Mitigation:** one explicit mapping table, bounded redacted Cause evidence, and Promise/Effect differential
tests.

### Effect version churn destabilizes public contracts

**Mitigation:** keep Effect types inside the companion package, version the adapter protocol, enforce a
compatibility range, and serialize only canonical Archimancy data.

## Rejected alternatives

### Make Effect the only Archimancy API

Rejected because it raises the learning and dependency floor, weakens ordinary TypeScript ergonomics, and
would make the framework less accessible without improving its durable semantics.

### Return a value that is both Promise and Effect

Rejected because eager/lazy execution, cancellation, ignored results, admission timing, and retry
ownership become ambiguous.

### Build a separate Effect model/provider DSL

Rejected because it creates duplicate domain declarations and provider authority.

### Require users to wrap every call with `Effect.tryPromise`

Rejected because it loses typed error, cancellation, receipt, and unknown-outcome semantics and provides
poor developer experience.

### Treat all Effect services as injectable Archimancy capabilities

Rejected because process-local implementation services are not necessarily serializable, deployable,
authorized application dependencies.

### Map workflows and schedules directly to fibers and Effect Schedule

Rejected because process-local execution cannot supply their durable lifecycle and recovery contracts.

## Resolved design decisions

1. Promise remains canonical; Effect is optional and first-class.
2. The preferred invocation is `Handle.effect(...)`, subject to dependency-isolation evidence.
3. `asEffect(Handle)(...)` is the required safe fallback, not a second-class afterthought.
4. No dual Promise/Effect return value is allowed.
5. Effect handlers use direct return when sound; otherwise one `effectHandler(...)` boundary wrapper.
6. Archimancy DI selects providers; generated Layers expose the selected runtime.
7. ArkType and Drizzle remain schema authorities.
8. Effect retry, Scope, Clock, and fibers retain process-local meanings unless an owning durable runtime
   explicitly records equivalent operations.
9. Unknown outcomes, receipts, fencing, and lifecycle remain Archimancy semantics.
10. The embedded reference environment is the first qualification consumer.
11. WASM/componentized support is evidence-qualified independently from native Node/Bun support.
12. Stable promotion is per handle/handler family and does not silently expand the frozen v0.9 release bar.

## Acceptance statement

This RFP succeeds when an Effect developer can compose ordinary Archimancy models, queries, capabilities,
workflows, Jobs, Sagas, actors, and agents with typed failures and structured concurrency while observing
the same authority, receipts, causal lineage, durable semantics, provider resolution, and infrastructure
plan as the Promise API.

It fails if Effect becomes mandatory, creates a second service/provider graph, weakens unknown-outcome or
retry safety, substitutes process-local constructs for durable primitives, leaks into Promise-only bundles,
or requires application authors to redefine their domain model.
