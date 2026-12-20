# Durable workflows and managed closures

v0.7 has one public durability declaration: `workflow(...)`. Ordinary
closures become managed retryable steps when a workflow calls them. There is
no public task catalog, alias map, or `context.task(...)` indirection.

A named optionless workflow uses `workflow(id, contract, handler)`. Add the
options argument only when the workflow or compiler-owned step needs retry,
timeout, provider, authority, or idempotency metadata. Handles provide direct
invocation, `start`, schedules, result observation, cancellation, and typed
signals.

## Engines

Two `WorkflowEngine` implementations run the same generated workers.

- `WorkflowEngine.rivet(...)` (`@archimancy/runtime-rivet`, preview) is the
  default. `defineLocalRuntime()` selects it and `archimancy dev` runs the pinned
  Rivet engine; on Kubernetes it joins the engine of an
  `ActorRuntime.rivet({ endpoint, token })`. Each run is one Rivet actor whose
  workflow history records step attempts, retry waits, sleeps, signal waits
  and child runs.
- `WorkflowEngine.hatchet(...)` (`@archimancy/runtime-hatchet`) provisions its
  pinned chart with an external CNPG database in PostgreSQL-only mode, with
  RabbitMQ disabled, or connects to an existing installation with
  `provision: false`. Select it locally with
  `defineLocalRuntime({ engine: 'hatchet-jetstream' })`.

The engine owns operational workflow history only. PostgreSQL models and v0.4
command transactions remain canonical application state.

## Step retries, backoff and timeouts

Both engines give a step the same policy:

- `retries: N` (default 3) allows N + 1 attempts: the first, then N retries.
- `retryBackoff: { factor, maxSeconds }` (default `{ factor: 2, maxSeconds: 60 }`)
  sets the wait before retry n to `factor ** n` seconds, capped at
  `maxSeconds`: 2 s, 4 s, 8 s, ... with the defaults.
- `executionTimeoutSeconds` (default 60) bounds one attempt. An attempt that
  exceeds it fails and is retried like any other failure. Its `context.signal`
  aborts, but code that ignores the signal keeps running and a retry can
  overlap it; make steps safe to repeat and pass `context.signal` to
  cancellable calls.
- A declared durable error (`context.fail(name, payload)`) or input that fails
  its schema ends the step without a retry.

## Provider-call accounting

Applications that include `@archimancy/usage` can inject its accounting authority
into an external-effect task:

```ts
platform.workflow(Acquire, {
  identity: AcquisitionWorker,
  providerAccounting: { providers: Usage.providerAccounting },
}, async (input, context) => {
  const plan = {
    providerCallId: input.attemptId,
    operationRef: `acquisition:${input.attemptId}`,
    provider: 'primary',
    capability: 'acquire',
    reservationRef: input.reservationRef,
  };
  return context.providerAccounting.providers.begin({
    ...plan,
    canonicalRequestHash: applicationProviderCallPlanHashV1(plan),
  });
});
```

The compiler injects the handle; application code never supplies database
credentials, `principalScope`, or timestamps. Canonical hashes cover the
pre-scope semantic payload and exclude only that operation's idempotency
identity. The runtime derives domain-separated storage identities from the
server-admitted `trustedContext.values.principalScope`, owns event time, and
scope-checks reads and mutations. Generated PostgreSQL transactions serialize
retries and atomically link call-state transitions to immutable cost rows.

Generated accounting SQL now uses the selected native model's trusted-context
name and schema. Each read and mutation installs the validated admitted value
with transaction-local `set_config` before accounting SQL runs. A model with
required access remains required when its database defaults to global access:
missing context refuses before SQL instead of substituting a principal ID.
The personal-work fallback described below remains the unscoped handle's
compatibility behavior; it does not satisfy a required RLS model. Call and cost
models must select the same scope and physical connection authority. Their
selected schema is passed to the accounting adapter. Older captured contracts lacking
the schema must be rebuilt; compilation names
`WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_SCHEMA_MISSING`.

The trusted-context envelope's HMAC digest proves transport integrity and may
change when its server secret rotates. It is deliberately not a storage
partition identity. Neither volatile workspace roles, issuer metadata, nor
authority revisions participate in the accounting partition. Changing the
admitted personal/workspace `principalScope` changes scope; when that optional
field is absent, accounting follows the maintained personal-work convention
and uses the admitted principal ID. A present malformed scope fails closed.

Cost rows enforce composite `(principal_scope, provider_call_ref)` foreign
keys to their call and same-scope self-foreign keys for reconciliation. The
reverse terminal/provisional references are deliberately transaction-enforced:
the call row exists before its cost evidence, while the supported Drizzle
foreign-key builder cannot emit a deferred cyclic constraint. The runtime
inserts and verifies every immutable cost row before publishing its reference
on the locked call projection; any missing/conflicting insert aborts before the
call update. A deterministic PostgreSQL-store regression exercises that
failure boundary. A future migration may add deferred reverse constraints when
the schema toolchain can model them without handwritten migration drift.

`@archimancy/usage/provider-accounting-runtime` and
`provider-accounting-postgres-runtime` are generated-worker entrypoints, not
application authoring APIs.

## Effect boundary

Durable orchestration may coordinate captured managed closures and child
workflows, sleep durably, emit or await typed signals, read its history-backed
clock, and observe cancellation. It may not perform external effects directly.
The compiler follows captured module-local helpers and lowers direct operation,
query, provider, and child-workflow calls into retryable steps. Hidden ambient
`fetch`, filesystem, wall-clock, randomness, or timer effects fail compilation.

Managed effects are at-least-once and must be retry-safe. Declare an
idempotency key the external system can honor. Canonical application state
still commits through an authorized model operation or application transaction;
workflow history is not a substitute for that commit.

```ts
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({
  name: 'hatchet',
  namespace: 'platform',
  adminCredentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-admin', namespace: 'platform' },
  database: { clusterName: 'hatchet-db', database: 'hatchet', storageSize: '8Gi' },
  admission: {
    replayWindowSeconds: 7 * 24 * 60 * 60,
    cleanupIntervalSeconds: 5 * 60,
    cleanupBatchSize: 1_000,
  },
}));

const ReviewTenant = platform.workflow.signal('tenant.review.v1', {
  input: type({ tenantId: 'string' }),
  actions: {
    approve: type({ 'comment?': 'string' }),
    reject: type({ reason: 'string' }),
  },
});
const TenantReviewer = platform.role('tenant-reviewer');
TenantReviewer.can(
  ReviewTenant.read,
  ReviewTenant.approve,
  ReviewTenant.reject,
);
const TenantReviewers = { role: 'tenant-reviewer' } as const;

const provision = platform.workflow(
  'tenant.provision.v1',
  {
    input: type({ tenantId: 'string', requestId: 'string' }),
    output: type({ endpoint: 'string' }),
  },
  {
    retries: 5,
    idempotencyKey: input => input.requestId,
  },
  async (input, context) =>
    provisionTenant(input, context.idempotencyKey, context.signal),
);

const onboard = platform.workflow(
  'tenant.onboard.v1',
  {
    input: type({ tenantId: 'string', requestId: 'string' }),
    output: type({ phase: "'Ready' | 'Rejected'", endpoint: 'string | null' }),
  },
  async (input) => {
    const provisioned = await provision(input, {
      idempotencyKey: input.requestId,
    });
    const review = await platform.workflow.emitSignal(ReviewTenant, {
      input: { tenantId: input.tenantId },
      target: { tenantId: input.tenantId },
      expiresIn: '24h',
      authorize: [TenantReviewers],
    });
    return (await review()).match({
      approve: async () => ({ phase: 'Ready', endpoint: provisioned.endpoint }),
      reject: async () => ({ phase: 'Rejected', endpoint: null }),
      expired: async () => ({ phase: 'Rejected', endpoint: null }),
    });
  },
);

const run = await onboard.start({ tenantId: 'tenant-a', requestId: 'request-1' });
const controller = new AbortController();
const result = await run.result({ signal: controller.signal, timeoutMs: 30_000 });
```

Child calls, signal contracts, action payloads, and durable outcomes are
inferred from direct handles. Generated workers validate payloads before
recording them. Result observation is abortable and deadline-bounded, and
repeated provider read failures terminate with a structured observation error.
Generated durable coordinators receive a one-year orchestration ceiling so
they can remain suspended on signals without inheriting the engine's short step
default. Retryable effect steps retain their own independently bounded
execution timeouts; an HTTP or client observation timeout never shortens the
durable run.

Task-scoped object-store bindings may select a least-privilege Kubernetes
Secret through an installation-derived value. Archimancy normalizes that value
into the portable graph before validating it, so each selected profile retains
one concrete workload credential without exposing secret material to the task
contract.

## Canonical state access

A managed closure does not receive database, JetStream, gateway, or
identity-provider credentials. It directly calls the smallest canonical
operations and bounded views it needs. The compiler discovers those handles,
derives a bounded execution principal, and rejects hidden or ambiguous
authority.

```ts
const executeAutomation = chirp.workflow('automation.execute.v1', {
  input: ExecuteAutomationInput,
  output: AutomationResult,
}, {
  authority: [
    AutomationRun.create.all(),
    Post.create.all(),
    AutomationRun.update.all(),
  ],
  principal: (input) => ({
    id: input.accountId,
    roles: ['automation-worker'],
    attributes: { automationId: input.automationId },
    authorizationVersion: 'automation-v1',
  }),
}, async (input, context) => {
  const safety = await AutomationControl.current();
  if (!safety.enabled) throw new Error('Automated publication is disabled.');
  const recent = await Post.homeTimeline({ limit: 20 });
  const run = await AutomationRun.create({
    id: context.invocationId,
    automationId: input.automationId,
  });
  // Generate and moderate from bounded `recent`, then call Post.create.
  return { runId: run.identity };
});
```

Direct operations still publish the ordinary versioned command envelope, await
its durable PostgreSQL result, and retain context-scoped idempotency. Direct
queries still pass through the generated query gateway with schema validation,
authorization, snapshot semantics, and budgets. The compiler-owned internal
admission is bound to the exact operation, input, audience, execution principal,
and catalog revision; no credential is exposed to application code.

Recurring schedules are desired state, not an ambient Hatchet client call. A committed event processor receives only its declared schedule aliases and reconciles one deterministic identity with a revision:

```ts
AutomationScheduleChanged.process('reconcile-automation-schedules', {
  schedules: { execute: executeAutomation },
  retry: { maxAttempts: 12, initialDelayMs: 500, maxDelayMs: 60_000 },
  budgets: { timeoutMs: 30_000, maxInputBytes: 64 * 1024 },
}, async (changed, context) => {
  await context.schedules.execute.reconcile({
    id: `automation-${changed.automationId}`,
    expression: changed.schedule,
    revision: String(context.event.sequence),
    enabled: changed.state === 'active',
    input: { automationId: changed.automationId },
  });
});
```

The provider adapter converges create, unchanged, replacement, suspension/deletion, and retry behavior under the processor deadline. Application code names no Hatchet API.

## Continue as new

A long job chains bounded runs with `context.continueAsNew(input)` instead of
calling its own handle (a workflow that captures its own handle is refused:
"callback dependency identifier … resolves to multiple values").

```ts
export const Drain = application.workflow('drain.v1', { input, output }, {}, async (input, context) => {
  const remaining = await drainOneBatch(input);
  if (remaining > 0) context.continueAsNew({ cursor: input.cursor + 1 });
  return { remaining };
});
```

The input is validated when called; call it at most once per run. After this
run's output validates, the worker starts one fresh run of the same workflow
under the same admitted principal and trusted context, keyed `<run id>:continue`
so a retried or replayed spawn reuses that run. This run still returns its own
output and does not wait for the next one. The workflow observation records
`succeeded` with reason `continued-as-new`. A run that fails starts nothing.
A single-step workflow (task options such as `retries`, or model and provider
calls, run its callback as one task) has the same `context.continueAsNew` on
its task context, keyed by the workflow's run; annotate that parameter as
`ApplicationTaskContext<…, Input>` when the options select the task overload.

## Root-run admission retention

The private workflow gateway persists one Kubernetes Lease for each exact
caller, workflow contract, and idempotency key. Repeating that tuple during the
configured replay window reattaches to the original root run, including
after a gateway response or process is lost. The idempotency key itself is not
stored in the Lease.

`WorkflowEngine.rivet({ admission })` and `WorkflowEngine.hatchet({ admission })`
control bounded retention. Defaults are
seven days for replay, a five-minute cleanup interval, and at most 1,000 records
inspected per pass. Cleanup advances through Kubernetes continuation tokens and
removes only records older than the replay window whose provider run is
terminal or confirmed absent. Active, recent, starting, malformed, or
unobservable runs remain intact. Every deletion carries the observed Lease UID,
so a concurrent replacement cannot be deleted accidentally. Expired
continuation tokens restart scanning from a fresh page, while provider or
Kubernetes uncertainty fails closed and is retried by a later pass.

The application Namespace remains the outer lifecycle authority for these
records. Shortening the replay window is therefore an explicit product
idempotency decision, not merely a storage optimization.

### Explicit terminal recovery

Ordinary replay always retains the original root-run reference, including when
that run failed. A workflow may separately opt into one explicit terminal
recovery with `terminalRecovery: { mode: 'explicit', replaySafeEffects: true,
maxTotalAttempts: 2 }`. There is no default opt-in and the two-attempt budget
includes the original run.

The same option applies when a function-native workflow is lowered to one
durable task because it declares task retries, operations, queries, providers,
objects, projections, or a service identity. Lowering preserves the option on
the root workflow handler; it does not convert task retries into root recovery
authority.

The recovery operation rechecks current caller authority and canonical input,
requires a stable recovery-request ID plus the expected sealed original run and
attempt, and accepts only a provider-confirmed `Failed` or `TimedOut` run. It
reserves attempt two by Kubernetes Lease resource-version compare-and-swap and
uses a distinct attempt-scoped provider admission identity. Duplicate recovery
requests converge on that reservation; another request, a stale predecessor,
an active/succeeded/cancelled run, or an exhausted budget fails closed.

The recovery route declares its ordinary route through `workflowOrigins`. The
generated HTTP worker inherits that origin's exact workflow handle and injects
it into the recovery handler, including when the handler calls the context
method through an alias or destructuring. It never substitutes an authored
module import for the generated gateway binding. Conflicting handles inherited
from multiple origins or from callback metadata fail compilation.
At runtime, an injected application-workflow wrapper is accepted only when its
`run` member is the exact handle registered by the generated worker.

Provider-create uncertainty never permits another dispatch. A later identical
recovery may adopt only a run found with the exact attempt-two admission
identity. Unresolved recovery reservations survive admission cleanup. Opt-in is
appropriate only when the workflow's durable effects preserve the same
business identifiers and can return an already committed result after a
partial-effect failure.

## Authoritative online-projection rebuilds

A generation-scoped online projection may name a promoted PostgreSQL model as its canonical rebuild source.
The model mapper produces the same typed stream payload consumed by the ordinary projection mapper, so
recovery does not introduce a second row schema or a provider-specific bulk-load API:

```ts
const HomeTimeline = PostTimelineChanged
  .project(TimelinePost, (change, output) =>
    change.operation === 'remove'
      ? output.remove({ partition: change.authorId, key: change.postId })
      : output.upsert({
          partition: change.authorId,
          key: change.postId,
          score: Date.parse(change.publishedAt),
          value: change,
        }),
  )
  .rebuildFrom(Post, (post, rebuild) =>
    post.deletedAt === null
      ? rebuild.source({
          operation: 'upsert',
          postId: post.id,
          authorId: post.authorId,
          publishedAt: post.publishedAt,
        })
      : rebuild.skip(),
  )
  .retain({ maxItemsPerPartition: 2_000, maxAge: '30d' });

const buildGeneration = workflow(
  'timeline.rebuild.v1',
  { input: type({ generation: 'string' }), output: RebuildResult },
  { idempotencyKey: input => input.generation },
  async input => HomeTimeline.rebuild(input),
);
```

The generated worker reads the promoted model and committed public-stream watermark from one bounded
PostgreSQL `REPEATABLE READ READ ONLY` MVCC snapshot. Model commands serialize stream-sequence allocation
with commit, so a command excluded from that snapshot is guaranteed to appear after the captured watermark;
the potentially long scan does not hold the commit lock or stall foreground publishing. The worker writes
checksummed immutable segments and a manifest to the declared object store, loads an inactive Valkey
generation, catches up retained events after the captured watermark, and atomically publishes only when the
candidate reaches the active projection checkpoint. The compiler infers the projection effect from
`HomeTimeline.rebuild(...)`; Archimancy owns the immutable evidence store and bounded rebuild defaults.
Advanced configuration remains available without making those mechanics part of ordinary workflow code.

The generation id is an immutable recovery identity. A retry validates the manifest scope, definition
digest, segment references, SHA-256 checksums, counts, and partitions before resuming; it does not rescan
authority after a complete manifest exists. Repeating an already-published generation returns the validated
result without rewriting the projection. A changed mapper or bound must use a new generation, partial
artifacts with different content fail closed, and a retention gap never publishes a partial candidate.
The previous generation and its evidence remain until an explicit retirement operation, providing a bounded
rollback window rather than an implicit garbage-collection promise.

## Generated runtime and infrastructure

Each worker group lowers to a self-contained, minified Node bundle in an immutable OCI build context, a Deployment with health and graceful drain behavior, a disruption budget, and a NetworkPolicy. TypeKro's `container()` boundary builds the content-tagged image before deployment. There is no source ConfigMap, unpack init container, or startup package installation. A Hatchet worker bundles the pinned Hatchet SDK; its heartbeat is adapted to an in-process implementation so the single-file bundle does not depend on sibling worker files.

Task workers allow outbound egress by default because tasks are the external-effect boundary. Set `worker.egress: 'sameNamespace'` only when every effect endpoint is deliberately namespace-local. Ingress remains restricted to the worker health port.

Provisioned Hatchet uses the chart-owned `hatchet-client-config` worker token. Users supply a separate external admin Secret with `adminEmail` and `adminPassword`. An external Hatchet installation may instead declare `workerTokenSecret`, `hostPort`, and `apiUrl` with `provision: false`.

## Supported v0.5 lifecycle

- bounded retries and exponential backoff
- task and workflow `run`, `start`, and schedule operations
- durable sleep and external-event waits
- child task and child workflow calls
- cancellation and graceful worker drain
- correlation, causation, and trace metadata propagation
- fixed replicas
- compensation in declared tasks and explicit `NeedsIntervention` outcomes

The release does not promise exactly-once effects, cross-provider transactions, or canonical state stored only in the workflow engine. The OrbStack gate is `bun run check:v05:prerelease:orbstack`.

KEDA Hatchet task-stat scaling and multi-replica Hatchet/CNPG topology are an experimental manifest-lowering surface in v0.5. Their generated contracts have local coverage, but automatic scaling behavior and control-plane/database failover are not production claims until dedicated live evidence is added. Manual worker replicas and bounded per-replica slots are the supported v0.5 scaling path.

### HTTP admission with optional observability

Generated HTTP workflow admission initializes its signed-envelope codec with or
without an Observability provider. Integrity observations are attached only when
the telemetry implementation is emitted; disabling telemetry does not remove
signature or admission-payload validation. The compiler regression executes the
emitted codec initializer in both configurations. Full HTTP startup and workflow
execution remain separate runtime qualification cases.

## Native edits with inherited trusted context

A generated function-native workflow edit carries admitted context values and its
original digest into every transactional model write. If that inherited context
does not yet include relational change scopes, the trusted worker derives them
with its configured operation-context secret. Already admitted scopes are
preserved. Reserved execution-principal values are restored after scope derivation
and do not become tenant scope inputs. An execution without a principal does not
gain new scopes through this normalization.

This keeps nested create/update/delete invalidations in the same admitted data
scope when a workflow begins with context values/digest but no precomputed scopes.
The emitted-worker regression executes this normalization; an installed database
journey remains necessary to qualify the full command and its downstream updates.
