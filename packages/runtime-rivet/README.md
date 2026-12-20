# @archimancy/runtime-rivet

A preview provider package that implements existing Archimancy runtime
primitives on [RivetKit](https://rivet.dev) (`rivetkit` 3.1.1; also
checked against a 3.0.0 engine, see below). It adds
no new primitive: application code keeps using the provider-neutral contracts,
and this package is one more implementation behind them.

## Primitive to RivetKit mapping

| Archimancy primitive (seam) | RivetKit capability | Status |
| --- | --- | --- |
| EventLog (`EventLog.rivet(...)`) | One actor per stream; its SQLite database (`c.db`) holds the ordered log, message-id dedup and retention | Implemented; generated gateways, HTTP servers, workflow operation effects and command processors select it from the graph |
| Event consumer (`ApplicationEventConsumerBinding`, `RunningApplicationEventConsumer`) | Durable consumer cursors and outstanding deliveries in the same actor's SQLite; pull, ack, nak, term and dead-letter are actor actions in single transactions | Implemented |
| Command processor (`ApplicationCommandProcessorBinding`) | The `commands` channel of the same stream, filtered by bound subject; the shared `executeApplicationCommandDelivery` runs each command | Implemented |
| ActorRuntime (`ActorRuntime.rivet(...)`) | One Rivet actor per Archimancy actor key; its SQLite holds state, receipts, the outbox, alarms and the fenced turn lease; alarms are `c.schedule` events | Implemented; selected by generated HTTP and query gateways through `ARCHIMANCY_RIVET_*` |
| WorkflowEngine (`WorkflowEngine.rivet(...)`) | One actor per run executing a `rivetkit/workflow` workflow: step attempts, retry waits, sleeps, signal waits and child runs are recorded in its history; admission, idempotency and observation records live in the actor's SQLite; recurring workflow schedules are one actor each, with next-fire alarms | Implemented; the default engine of the Local runtime; generated workflow workers select it from the graph |
| Scheduler (`Scheduler.rivet(...)`) | One actor per schedule instance; occurrences fire from `c.schedule` alarms | Implemented |

Rivet actor KV, actor state and queues are deprecated in RivetKit 3.0, so every
authority here lives in actor SQLite and work arrives through actions.

## First slice: the event log

Why this primitive: it has a small provider-neutral interface, an existing
runtime transport switch, and two existing providers (NATS JetStream and
Kinesis) to compare against. Rivet's single-writer actor per key makes
deduplicated appends and fenced delivery settlement plain SQLite transactions.

Behaviour matches the JetStream adapter: deduplication by message id within
retention, at-least-once delivery acknowledged only after the binding resolves,
attempt numbers restored from the delivery count, bounded exponential retry,
dead letters on the `dead-letter` channel, consumer lag, and durable cursors.
Two differences: a dead letter and the retirement of its source delivery commit
atomically, and settlements are fenced by delivery count, so a late result from
a superseded delivery cannot settle a newer one.

The workload process joins the engine as an actor host (`registry.startAndWait`)
and holds a client. Leases are shared per connection and drained when the last
publisher or consumer is released. Signal handling stays with the application.

Conformance: `packages/testing/src/event-log-conformance.ts` is a
provider-neutral black-box suite with seven checks. This package runs it against a
real local engine, and `packages/runtime-nats` runs the same suite against a live
JetStream server when `ARCHIMANCY_JETSTREAM_SERVERS` is set. Command processing has
its own provider-neutral suite, `packages/testing/src/command-processor-conformance.ts`
(acknowledgement after the binding resolves, bound commands only, retry
attempts, durable rejections, one terminal record, cursor resume), which this
package runs on the same engine.

## ActorRuntime

`createRivetApplicationActorRuntime` is the per-key store behind the shared
Archimancy turn executor (`executeApplicationActorTurn` in
`@archimancy/archimancy/actor-runtime`). The application callback runs in the
workload between the store's `begin` and `commit`, under a lease the workload
renews every third of `leaseMs`. A newer lease fences the old one, so a worker
that stops renewing can never commit after another took the key over. Alarms
are Rivet schedules: when one is due, the actor hands it to `deliverAlarm` in
the workload that hosts it, and retires the occurrence once its turn commits
or replays. A failed delivery retries with backoff; on wake an actor re-arms
any alarm that is still pending.

Rivet stores the logical actor only. An actor that also needs a running
process (a browser, a coding agent, a sandbox) keeps its identity, turns and
receipts here and gets the process from a `ProcessActorRuntime` host (the Local
host, or Agent Substrate) for one fenced epoch; `browserActor()` composes the
two. Neither seam knows which implementation sits on the other side.

Conformance: `packages/testing/src/actor-runtime-conformance.ts` (exported as
`@archimancy/testing/actor-runtime`) checks serialized turns, receipts and
idempotency, alarms (fire, cancel, reschedule), durability across a worker
restart and actor sleep, and takeover from a lost worker. This package runs
it on a local engine with two workers; the default runtime runs the same suite
and skips only the multi-worker check.

Profile inputs match the TypeKro Rivet control-plane composition:
`ActorRuntime.rivet({ endpoint: nodeEndpoint, token: { secret: <name>-token, key: 'token' }, namespace: 'default', pool })`.
HTTP is accepted only on loopback and cluster-internal service addresses.

An application that selects `ActorRuntime.rivet(...)` declares
`@archimancy/runtime-rivet` among its own dependencies. The compiler names the
package only in the gateways it generates for that selection, so RivetKit is
bundled and installed only by applications that select it.

## WorkflowEngine

`WorkflowEngine.rivet({ actorRuntime })` runs workflows on the engine of the
selected `ActorRuntime.rivet(...)`, in its own pool (`workflows` by default).
`defineLocalRuntime()` selects it unless the profile asks for
`engine: 'hatchet-jetstream'`. A replay of a run returns recorded results for
finished steps, sleeps and signals, so only the unfinished step runs again.

A step declared with `retries: N`, `retryBackoff: { factor, maxSeconds }` and
`executionTimeoutSeconds` behaves as it does on Hatchet:

- it runs at most N + 1 times: the first attempt, then N retries;
- the wait before retry n is `factor ** n` seconds, capped at `maxSeconds`
  (with the defaults `factor: 2, maxSeconds: 60`: 2 s, 4 s, 8 s, ...);
- an attempt that exceeds `executionTimeoutSeconds` fails and is retried like
  any other failure; its `context.signal` aborts, but code that ignores the
  signal keeps running, so a retry can overlap it;
- a declared durable error (`context.fail(...)`) or a non-retryable contract
  refusal ends the step at once.

Each attempt is a recorded RivetKit step with no RivetKit retries of its own
and each wait is a recorded durable sleep. Archimancy owns the schedule because
RivetKit's step retry only doubles its wait; owning it also makes the attempt
number (`context.attempt`) durable across worker restarts.

Conformance: `test/workflow-runtime.vertical.test.ts` runs start, attach,
idempotency, retries and backoff, timeouts, durable errors, worker crash and
replay, signals, child runs, cancellation and schedules against a real local
engine, and `packages/compiler/test/workflow-engine-rivet-parity.vertical.test.ts`
runs a compiler-emitted worker bundle on it.

## Engine lifecycle

This package never starts, configures or stops a Rivet Engine.
`ActorRuntime.rivet({ endpoint, token })` joins an engine another owner runs
(on Kubernetes, the TypeKro Rivet control-plane composition). Workloads get
`ARCHIMANCY_RIVET_ENDPOINT`, `_NAMESPACE`, `_POOL` and the token Secret by
reference. `ActorRuntime.rivet()` with no endpoint means the application owns
the engine: on Local the API lifetime runs `rivetdev/engine` 3.1.1, pinned by
digest, as an Alchemy Docker container with a retained volume and a private
admin token, and configures the pool before workloads start. The HTTP gateway
hosts actors and their alarms; query gateways join as clients only. When
Rivet is selected nothing falls back to local actor state.

The test harness in `test/local-rivet-engine.ts` owns a throwaway engine for
the conformance suites.

## Node pools

The engine places an actor on any node of its pool, so each pool hosts one
role: application actor stores (`ActorRuntime.rivet`'s pool, whose alarms
need the workload's actor runtime) or event-log streams (`EventLog.rivet`'s
pool, `events` by default). A process that tries to host both roles on one
pool is refused. Engine 3.1.1 accepts nodes in a pool nobody configured; the
owned Local engine configures the actor pool (drain on version upgrade), and
on Kubernetes the engine owner configures both.

## Selection

```ts
const actors = ActorRuntime.rivet();
profile.provide(ActorRuntime, actors);
profile.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ORDERS' }));
```

`EventLog.rivet(...)` owns no infrastructure: its streams run on the engine of
the selected `ActorRuntime.rivet(...)`. Generated workloads receive the engine
connection (`ARCHIMANCY_RIVET_ENDPOINT`, `_NAMESPACE`, `_TOKEN`) from the actor
runtime and the stream from the event log (`ARCHIMANCY_EVENT_TRANSPORT=rivet`,
`ARCHIMANCY_RIVET_STREAM`, `ARCHIMANCY_RIVET_EVENT_POOL`). On Local that engine is
the owned Alchemy container; on Kubernetes it is the engine given to
`ActorRuntime.rivet({ endpoint, token })`. Lakehouse publications do not read a
Rivet event log yet and are refused at compile time.

A runtime that builds its own publisher passes
`rivet: createRivetEventLog` to
`createApplicationEventLogPublisherFromEnvironmentWithAdapters`. The default
loader does not include Rivet on purpose: RivetKit loads a native addon, and
that addon must not enter every generated bundle.
