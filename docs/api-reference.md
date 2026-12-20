# API Reference

For the native Drizzle/Kubernetes model, trusted-context, migration, query,
stream, client, and projection contracts, see
[Native Models and Live Queries](./native-models-and-live-queries.md).

This is the supported public surface for the `archimancy` v0.8 candidate.
It includes the earlier application substrate, durable messaging and
workflows, native models, live queries, browser facades, application hosting,
the v0.7 function-native execution and Agentic Start contracts, and the v0.8
portable planning, scheduling, actor, observability, lakehouse, and development
environment extensions.

## Packages

The authoritative [package and module catalog](./packages.md) lists every
published boundary, its runtime zone, and when to install it.

Most application authors need only:

- `@archimancy/archimancy` for application authoring;
- selected application modules such as `documents`, `conversations`, or
  `billing`;
- selected provider/runtime adapters; and
- `@archimancy/react`, `@archimancy/server`, or a framework integration when the
  application has a web surface.

Operator-only and WASM code should prefer the focused `@archimancy/sdk` surface.
Compiler, deployment, and provider packages are public extension seams but are
normally reached through `@archimancy/cli`.

### Celld Kubernetes operator

`@archimancy/celld-operator` is an independently consumable provider package,
not part of the ordinary application-authoring surface. Its root exports the
`CelldFleet` CRD contract, exact versioned Secret contracts, the Archimancy
operator definition, and deterministic fleet-child rendering. The
`/typekro` subpath exposes the cluster-singleton bootstrap and namespaced fleet
installation compositions without eagerly loading TypeKro from the package
root. The `/testing` subpath exposes lifecycle fixtures.

Application authors continue to select the provider-neutral Celld actor
runtime. The compiler then builds the generated Worker and operator artifacts;
TypeKro/Alchemy owns the singleton control plane, dependencies, and
`CelldFleet`; the operator exclusively owns the fleet StatefulSet, Services,
Job, NetworkPolicy, PodDisruptionBudget, optional ServiceAccount, status, and
finalizer. Omitting the bootstrap `namespace` creates and owns
`archimancy-celld-system`; passing a namespace consumes that externally owned
namespace. There is no ambiguous namespace-ownership flag.

### Independent development environment

`@archimancy/dev` owns the local-only v0.8 Builder preview. Its root exports the
reviewed change coordinator, durable journal, workspace mutation contracts,
and `applicationPlanSelectionResolver()`. The `/server` and `/ui` subpaths own
the application-independent loopback daemon and portal; `/agent` defines the
provider-neutral coding-agent protocol; `/agent/opencode` is the maintained
OpenCode adapter; and `/skills` publishes the version-matched framework catalog.

Generated development UI may emit
`data-archimancy-provenance="<semantic-node-id>"`. This value is an opaque hint,
not a source path or mutation capability. Immediately before capture the Vite
toolbar reads the daemon's bridge context and submits the current
`ApplicationPlan.sourceDigest`; the daemon rejects stale revisions, replayed
nonces, hostile origins, oversized content, and unknown identities. Only the
daemon resolves the hint into workspace-relative source provenance, semantic
graph nodes, operation context, and plan records.

`DevelopmentCoordinator` persists admitted attachments, named conversation
referents, proposals, exact approval scopes, validation receipts, apply state,
and undo state in the hash-chained SQLite/WAL journal. Agent output remains
advisory: it cannot bypass approval, optimistic file digests, required
validation, path/symlink confinement, secret redaction, or agent-owned undo.
The portal and journal remain usable while the generated application fails to
compile or start.

### Code-agent preview

`@archimancy/code-agent` owns the provider-neutral `codeAgent()` composition and
the small `AgentHarness`, `CodeWorkspace`, `SourceRepository`, and
`ProcessRunner` capability contracts. Its `/runtime` subpath hydrates selected
providers, while `/http` exposes the authenticated, bounded provider boundary
used when actor execution and the harness/workspace processes have separate
execution identities. The package also includes deterministic and fenced local
providers for tests and development.

The repository-scoped actor serializes turns. Every request has a distinct
stable run identity and idempotency receipt, and the workspace lease fences one
active writer. Repository changes use compare-and-swap digests and validation
commands use stable receipt identities. `@archimancy/dev/agent/opencode-code-harness`
is the maintained OpenCode adapter; it is deliberately outside the semantic
package so another harness can replace it without changing application code.

The umbrella package is the normal application-authoring and integration surface. Code that must be captured inside a minimal WASM reconciliation closure should import focused handler-safe APIs from `@archimancy/sdk` or an explicitly documented handler-safe subpath. The compiler follows the reachable closure and fails closed on unsupported Node or integration dependencies; it does not promise that importing the umbrella entrypoint from inside a handler is minimal or portable.

Generated browser facades use the same-origin `/__archimancy/v1` authority for route-loader preloads even
before React mounts. `ArchimancyProvider` supplies live-query/mutation hooks and may override the browser
clients or base URL. If overlapping providers make a direct model call ambiguous, the client fails closed;
context-bound React hooks continue to use their nearest provider.

Static dispatcher capture preserves the defining source module and authored handler expression through discovery metadata. Reachable declarations are emitted in isolated module scopes, so unrelated duplicate helper names and explicitly aliased same-named imports retain normal JavaScript module semantics. Missing source provenance, unresolved lexical state, and unsupported capture cycles still fail closed with the handler and dependency named.

## SDK Authoring

Use `sdk.crd()` to define a Kubernetes custom resource shape from a supported schema source.

Supported schema sources:

- JSON Schema in the supported Kubernetes structural subset
- ArkType schemas that normalize into that structural subset
- custom schema sources only when downstream compiler support can validate them safely

Use `sdk.operator()` to define:

- operator name
- deployment namespace and replica policy
- owned CRDs
- declared Kubernetes permissions
- optional runtime settings
- reconcile/finalize/event handlers
- declared external capabilities

Handlers may use proxy-first mutation syntax. The SDK records mutations as operation plans; handlers do not receive an ambient Kubernetes client.

For capability-aware handlers, use the operator-scoped registration form. It infers declared Kubernetes connection aliases and rejects undeclared or non-Kubernetes aliases at typecheck time:

```ts
sdk.operator({
  resources: { Work },
  capabilities: { destination },
  handlers: ({ resources }) => [
    resources.Work.on.context.reconcile((_work, ctx) => {
      const cluster = ctx.kubernetes.connection('destination');
      return ctx.noop();
    }),
  ],
});
```

Declare remote-readable kinds with `sdk.kubernetes.resource({ ..., access: 'connection' })`. Connection lists require an explicit `limit` from 1 through 500. Remote mutations require either owner-bound managed authority or an exact UID/resourceVersion precondition. Installation bindings are supplied through the compiler or CLI and never enter handler input. See [Kubernetes connections](kubernetes-connections.md).

Proxy handlers include small Kubernetes object factories for common built-ins used in examples. For example, `job.k8s.ConfigMap({ name, namespace, data })` returns a real ConfigMap object with top-level `data`, `job.apply(object)` records a server-side apply operation for it, and `job.delete(object)` records a delete by object reference. The older `job.batch.*` alias remains available for existing examples, but `job.k8s.*` is the golden-path spelling.

## v0.3 App Golden Path

Use the top-level `app(name, options)` builder for first-contact application authoring. It is the stable v0.3 inference boundary for resources, models, routes, reconciliation, jobs, default namespace, generated artifacts, and app graph metadata.

The primary authoring sequence is:

- `const myApp = app('name', { namespace, apiVersion, kind })`
- `myApp.resource('Kind', { spec, status })` for schema-first CRDs
- `myApp.storage.postgres('db', { database, migrations: 'generated-job' })` for the concrete Postgres `TransactionalDatabase` slice
- `myApp.model('Name', { spec, indexes })` for storage-backed app data
- `const api = myApp.http('public-api', options)` followed by
  `api.post(name, path, { input, output, authorize }, handler)` for typed,
  function-native HTTP routes
- `Resource.on.reconcile(handler)` for continuous reconciliation with an inferred generated operator
- `resource(..., { controller: ApplicationResourceControllerOptions })` for
  advanced placement, secondary watches, and explicit RBAC without a parallel
  application-level registrar
- `Resource.on.finalize(handler, options)` for resource-owned cleanup
- `Resource.on.created(handler)`, `.updated(handler)`, and `.deleted(handler)` for resource-owned lifecycle facts
- `myApp.resource('Kind', { ..., controller: deploymentOptions })` only when the inferred operator needs explicit placement or SDK RBAC
- `myApp.install(childApp, { spec })` to statically nest another installable Application into the generated TypeKro graph
- `myApp.composition` when a TypeKro composition is needed

The Application object deliberately exposes neither `reconcile` nor `on`.
Resource behavior is declared once on `Resource.on.*`; the framework groups
those declarations into one inferred controller per CRD and replays its
installation during Application materialization.

`app.http(...)` deliberately has no wrapping configuration callback. Its final
request closure is schema-validated, receives a framework-authenticated
principal, and contributes one context-scoped idempotent route boundary to the
application graph.

A typed route is published when its operation (the value `api.post(...)`
returns) is exported from the application entrypoint. A server-only route says
so with `internal: true` in its contract (`{ input, output, internal: true }`):
its HTTP worker serves it inside the application and it is never published. A
declared route that is neither exported nor `internal: true` fails compilation
with `APPLICATION_HTTP_ROUTE_NOT_EXPORTED`, naming the operation; exporting an
`internal: true` route fails with `APPLICATION_HTTP_ROUTE_INTERNAL_EXPORTED`.
Webhook routes are served by their receiver and need neither. `app.server(name, options, configure)` is the advanced raw
HTTP escape hatch for legacy HTML/form workloads; it is not an alias for
`app.http`.

Provider APIs such as `app.provide(TransactionalDatabase, ...)`, `app.defaults(...)`, and explicit `app.server(...)` options remain supported for advanced composition. They should be treated as progressive disclosure: use them when you need a non-default binding, explicit provider ownership, or lower-level compatibility inspection.

### Callback-native modules

Reusable application features use the top-level `module()` function:

```ts
const notes = module(
  'notes',
  { schema: { Note, NoteRelations } },
  application => {
    const Notes = Note.view(contract, listNotes);
    const Member = application.role('member');
    Member.can(Note.create, Notes);
    return { Note, Notes, Member };
  },
);

export const { Note, Notes } = application.include(notes);
```

Use `module(name, setup)` when the application database already contains the
models or when top-level returned models/relations can be inferred after setup.
Use `module(name, { schema }, setup)` when setup itself needs promoted model
facets. The returned plain object retains its exact inferred type and is
validated and frozen by Archimancy. Inclusion runs once per application; the
same module may be included in separate applications without sharing bindings.
An explicit empty schema (`{ schema: {} }`) is equivalent to the callback-only
form and does not create a model or query-schema binding.
Distinct modules with the same stable name, conflicting schema members,
ambiguous databases, missing providers, symbol exports, unsafe names, and
undefined exports fail closed. `defineApplicationModule()` is a deprecated
compatibility adapter, not the public golden path.

PostgreSQL ownership is explicit when data must outlive the Application graph. The compact default,
`TransactionalDatabase.postgres()`, makes the CNPG `Cluster` a KRO child and therefore deletes it with the Application
instance. A retained application-owned database uses
`TransactionalDatabase.postgres({ ownership: 'direct-provisioned', lifecycle: { deletionPolicy: 'retain' } })`; deployment
prepares it through a recorded TypeKro direct factory and the KRO graph observes it with `externalRef` without
adopting it. Use `deletionPolicy: 'delete'` for a disposable direct-managed database, or
`ownership: 'external'` with `provision: false` or an explicit `cluster` reference for infrastructure owned
outside Archimancy. Direct ownership without an explicit deletion policy fails at authoring time, and a KRO-owned
cluster is never silently adopted into the direct lifecycle.

`app.install(child, { name?, spec, dependsOn? })` calls the child Application's TypeKro composition while the
parent graph is being materialized. TypeKro statically merges the child resources and exposes the child's typed
status proxy to the parent; no operator builds a second graph during reconciliation. `name` is stable graph
evidence, while Kubernetes names and namespaces remain fields of the child's typed spec. Use the child
installation model's normal create/update/delete operations instead when an independently owned child CR and
separate lifecycle are required.

`app.secret(name, options)` makes Secret ownership explicit. An explicit `secretName` defaults to `ownership: 'external'`: archimancy emits references and workload wiring, but does not emit or own the Secret object. A generated name defaults to `ownership: 'generated'`; archimancy emits the empty Secret shell while leaving Secret data runtime/user-owned. Set `ownership` explicitly when the default is not the intended lifecycle. archimancy never emits an empty `data` map for an externally populated key, because doing so would claim and potentially erase that key under server-side apply.

Generated route handlers receive `{ params, query, form, formData }`. Prefer `params` for route variables and `form.string(...)` / `form.enum(...)` for HTML form inputs. Model `create(...)` accepts flat spec input in the generated path, so `Account.create({ tenant, email })` is the preferred spelling for app routes.

## Operation Plans

Operation kinds are:

- `apply`
- `patch`
- `delete`
- `status`
- `event`
- `finalizer`
- `requeue`

The Rust host validates the normalized plan before effects. Invalid operation order, invalid refs, undeclared RBAC, undeclared finalizer ownership, malformed patches, invalid namespace/scope, and unsupported status writes fail closed.

Delete options may include `{ preconditions: { uid, resourceVersion? } }`. The host forwards these as
Kubernetes delete preconditions; connection-scoped deletes also require the same precondition to match
verified remote mutation authority.

## DNS Publication

`@archimancy/archimancy/dns` exports provider-neutral A, AAAA, and CNAME normalization plus a first-party
ExternalDNS adapter. `dns.externalDns.resource(...)` declares the structural `DNSEndpoint` read surface.
`dns.externalDns.decide(...)` returns one create apply, guarded update patch, no-op, conflict, or
unsupported decision; `decideDelete(...)` requires current UID evidence and an installation that proves
sync deletion semantics.

Local controller observation can use
`targetNameFromSourceField` secondary-watch mapping to read one declared source label or annotation and
enqueue exactly one target by name. Connection-scoped resources use bounded polling/requeue and never
receive a local watch. See [DNS publication from operators](dns-publication.md) for the ownership,
capability, observation, and propagation boundaries.

## Status Helpers

`@archimancy/sdk` exports helpers for common condition and status patterns. Generated CRDs can admit runtime-authored `Ready` conditions, `observedGeneration`, phase/reason/message fields, and durable external-effect records.

## Runtime secrets

`app.runtimeSecret(name, options)` declares a secret the application acquires
while it runs, such as a signing key another service returns.

```ts
const SigningKey = app.runtimeSecret('webhook-signing-key', {
  value: type({ key: 'string' }),   // checked on store and on use
  readers: [signingRuntime],         // private runtimes from defineApplicationProviderRuntime
  retainGenerations: 2,              // current and previous, for rotation overlap
});
```

- Only workflow steps write. `SigningKey.store(value)` stores the first or a
  new generation, `rotate(value)` stores a new one and refuses when nothing is
  stored, and `revoke()` deletes every generation and destroys the secret's
  keys. They return metadata (secret, generation, time), never the value.
  Outside a workflow step they refuse with
  `APPLICATION_RUNTIME_SECRET_WRITER_UNAVAILABLE`; an HTTP handler starts a
  workflow instead. A workflow body that writes a runtime secret runs as a
  durable task.
- Only the readers' private runtimes read, through
  `runtime.runtimeSecrets[name].use(fn)` or `useGeneration(n, fn)`. `use`
  holds the plaintext in memory for that call only. Provider code must not
  log, return or keep the value; the framework cannot enforce that inside the
  callback.
- Each secret has its own sealing key pair. Writers seal each generation to
  the public key, so a workflow cannot open what it stores. Private keys stay
  with the readers: the custodian reader creates the first key at startup and
  destroys keys on revoke; other readers can only open. Readers are
  identified by implementation name. When each profile has its own runtime
  of the same implementation, list one of them: that single `readers` entry
  covers whichever profile is installed, and the installed runtime is the
  custodian (listing them all is refused, because the entries repeat one
  implementation). With one reader, it is the custodian. When `readers` lists
  runtimes of different implementations for the same provider slot (only one
  is installed at a time), the installed one is the custodian, and an
  installation that selects two of them is refused with
  `RUNTIME_SECRET_CUSTODIAN_AMBIGUOUS`. For readers of different providers,
  name the custodian with `custodian`. Revoking also destroys
  the private keys, so copies of sealed generations left in database backups
  cannot be opened.
- Values never appear in logs, errors, command results or audit rows. Audit
  rows record stores, revocations and key rotations with the secret,
  generation, workload and time; uses are counted per workload.
- Sealed generations live in the application database (`database`, or the
  application's only database). On Local, keys are kept in
  `runtime-secret-keys.json` (mode 0600) under the application's retained
  state, and only reader workloads receive its path.
- Revoke goes through the custodian. The workflow deletes the generations and
  key rows and files a destroy request in one transaction, then waits; the
  receipt says `keyDestroyed: true` only after the custodian confirms. The
  database accepts a request only with the secret's writer key, which only
  the workflow workers that write that secret receive, and a completion only
  with its custodian key; the custodian also re-checks that the requester is
  one of the secret's writers. After destroying the keys the custodian creates
  a new sealing key, so a later `store` works. A retried step joins the
  request it already filed.
- Not yet available: cluster key custody (readers outside Local refuse with
  `ARCHIMANCY_RUNTIME_SECRET_CUSTODY_UNAVAILABLE`).

Application tests can use the in-memory vault from
`@archimancy/operations/runtime-secret-conformance`:
`installTestApplicationRuntimeSecretWriter(createTestApplicationRuntimeSecretVault())`
makes the handles write to it, and `createApplicationRuntimeSecretReader({ vault, ... })`
reads it, with no key material. Vault backends prove the seam with
`applicationRuntimeSecretVaultConformance({ describe, it }, makeVault)`.

## Testing Harness

`testing.testOperator(operator)` supports local assertions for:

- operator manifest metadata
- RBAC
- structural schema expectations
- apply/patch/delete/status/event/requeue/finalizer operations
- external-effect records

Local tests do not prove Kubernetes API acceptance; use E2E suites for that.

## Compiler

`createCompilerPipeline().run()` compiles an entrypoint into `dist/archimancy` by default.

The compiler emits:

- `operator-manifest.json`
- `contract/runtime-contract.json`
- `contract/archimancy-handler.wit`
- `wasm/handler.wasm`
- `bundle/handler.js`
- `bundle/handler.js.map`
- `kubernetes/*.yaml`
- `Dockerfile.archimancy-runtime`
- `apply.sh`

For `archimancy build <entrypoint> --typekro`, the compiler also emits `typekro/apply.sh`. That script applies TypeKro composition resources in CRD-first phases and retries later resources so KRO-generated APIs can become discoverable before graph instances are applied. Programmatic `factory('kro').deploy(...)` flows use TypeKro's public `kroPrerequisites.resources` support so generated archimancy CRDs are established before the ResourceGraphDefinition that references their custom resources.

Unsupported compiler options fail closed or are documented as unsupported. archimancy does not silently ignore unsupported runtime, ABI, schema, host-import, or packaging semantics.

## CLI

The `archimancy` CLI is intentionally thin:

- `archimancy build <entrypoint>` compiles generated operator artifacts.
- `archimancy build <entrypoint> --connection-bindings <file>` applies the exact alias-to-Secret/context/endpoint-policy installation overlay before emitting artifacts.
- `archimancy build <entrypoint> --typekro [--composition-name <export>]` compiles an exported archimancy TypeKro composition and emits inspectable composition resources.
- With `--typekro`, the connection-binding file is an operator-name-to-alias-map so each nested operator receives its own exact installation overlay.
- `archimancy explain <reason>` explains known diagnostics.
- `archimancy replay inspect <artifact>` inspects or executes replay artifacts.
- `archimancy test [...args]` forwards to Vitest.

The workspace exposes the v0.3 flagship through `examples/tenant-platform.ts`. Build its artifacts with `bun run archimancy build examples/tenant-platform.ts --typekro --composition-name tenantPlatform --out-dir dist/examples/tenant-platform`.

The v0.2 flagship TypeKro example remains available through `examples/guestbook.ts`. It is a pure archimancy/TypeKro composition: `GuestBook` reconciles a responsive rendered website from typed live `GuestBookEntry` reads into authoritative status, serves cached entries through an `app.server(...)`, buffers page views into bounded `GuestBookPageViewBucket` resources, and uses `app.expose(...)` for local HTTP or public Ingress/cert-manager/ExternalDNS intent. Build its artifacts with `bun run build:guestbook`.

`app.expose(...)` accepts a generated server binding, a generated v0.6 gateway binding, or an explicit Service name. Binding the workload is preferred because Archimancy derives its generated Service name, namespace, and port. Managed TLS requires an explicit `Certificate` provider such as `Certificate.certManager(...)`; managed DNS requires an explicit `DnsPublication` provider such as `DnsPublication.externalDns()`. Those declarations create application-owned namespaced intent and do not install or own the cluster-wide controllers.

TLS is one explicit ownership intent: `{ mode: "managed" }` asks the selected Certificate provider to own the Secret, `{ mode: "external", secretName }` references an externally owned Secret, and `{ mode: "disabled" }` requests plaintext transport. The former string-mode plus separate `tlsSecretName` shape has been removed so ownership cannot be inferred from two independent fields.

No `dev` or `package` command is promised in v0.3.

## Native Model Lifecycle

A promoted Drizzle model exposes schema-derived `Model.create`, `Model.update`, and `Model.delete`
(with `Model.deleteMany` for a bounded list of rows, see [commands](commands.md)) operations plus typed `Model.on.create`, `Model.on.update`, and `Model.on.delete` committed-event handlers.
`Model.<mutation>.beforeCommit(options, handler)` adds one transaction-authoritative policy hook for
authorization, validation, derivation, transaction participants, and declared event/command outboxes. It
does not create a second public action or event path. The framework owns the conventional mutation,
durable result, versioned lifecycle event, replay stream, and bounded processor lowering.
An ordinary error thrown by this policy becomes the conventional operation's durable
`policyRejected` result and is acknowledged without broker redelivery; authors do not classify expected
policy decisions manually. PostgreSQL serialization, deadlock, and optimistic-concurrency failures remain
retryable from a clean transaction boundary. Policy rejection rolls back the model mutation, history,
transition, and outbox before recording its idempotently replayable terminal result.

The compiler captures immutable module constants, module-local helpers, imports,
declared runtime handles, and same-authority relational views referenced by a
`beforeCommit` policy. A captured view executes with the admitted principal and
trusted context against the command's active PostgreSQL transaction, so it can
observe staged state without opening a sibling connection. Unsupported or
unresolved dependencies stop compilation before callback artifacts are written.

Lifecycle handlers receive inferred snapshots: create has `value`; update has `previous` and `current`;
delete has `previous` and a typed tombstone. Handler context exposes event identity, stream name/version,
sequence, recorded time, partition, opaque admitted-context digest, stable idempotency key, admitted
principal and trusted values, attempt, and abort signal. Principal/trusted values are available only inside
generated server-side processors and are excluded from public replay and SSE. Essential initialization
belongs in database defaults or `beforeCommit`; `on.*` is retryable post-commit work.

Genuinely exceptional non-CRUD behavior is an ordinary exported TypeScript
function containing `Model.edit(...)` or direct model calls. The compiler
discovers its statically reachable model/event dependencies and lowers the
function through the same operation catalog, authority, durable-result, and
transactional-outbox machinery. Authors do not maintain `.actions({...})` or
`.action(...)` registries; public type and runtime tests enforce that they are
absent. A named, idempotent operation with typed rejections and a retained
outcome is `Model.operation(...)` on a native model (docs/commands.md, Domain
operations), which lowers to its record model's create. A write callback may reach several
models when they share one required PostgreSQL transaction authority; the
compiler selects one writable participant as `primaryModel`, and graph
validation rejects a missing or read-only primary and every cross-authority
participant set.

`atomicApplicationNativeModelEdit(primary.edit, identity, participants,
handler)` declares a same-database multi-model transaction. Participant reads,
edits, and `Model.insert(value)` use the primary transaction's clients. The
compiler rejects participants with a different runtime database, connection
authority, or non-required transaction contract.

Native edit handlers receive `(target, context)`. `context.now` is the ISO
evaluation time captured from the framework-owned durable command envelope
before transaction retries; `context.commandId` and `context.attempt` identify
the operation delivery, and `context.id(scope)` derives a deterministic child
identity. The same immutable context reaches nested participant edits. Existing
one-argument handlers remain valid. An application payload, query parameter or
direct helper caller cannot provide or override this context, and duplicate
delivery returns the retained durable result without rerunning the handler.

A promoted relational, analytical, or Kubernetes model exposes two
function-native read declarations. `Model.query(contract, implementation)` is
a one-shot authorized snapshot; `Model.view(contract, implementation)` is the
persistent invalidation-aware form used by live clients. Both infer stable
identity from a named implementation and share typed input/output schemas,
read dependencies, provider authority, trusted context, and hard budgets. The
application graph records `query` versus `view` explicitly rather than making
the runtime infer lifecycle semantics from client usage.

Input and output accept the same `SchemaInput<T>` boundary as the SDK. ArkType
remains the concise authoring default, while a typed `JsonSchemaSource<T>` or
maintained runtime schema preserves `T`, emits its normalized structural JSON
Schema, and validates through the shared runtime adapter.

## Maintained Operations UI

`application.include(operationsOverview)` installs the bounded,
administrator-authorized provider/workflow/delivery/authority overview used by
a fresh product. It contributes only the operational-observation and
authority-audit schema; it does not silently add conversations, approvals,
artifacts, evaluations, billing, or usage.

Applications that intentionally include that complete maintained product suite
use `application.include(operationsControlCenter)` instead. Both expose an
`ApplicationOperationsSnapshot` to the router-neutral React control center.
The UI leads with failed, blocked, waiting, degraded, and unknown evidence and
retains category/id identifiers while keeping raw evidence and credentials
server-side.

Pure browser health classification is exported separately from
`@archimancy/operations-ui/health`. Importing that entrypoint cannot pull the
server-only authority, receipt-signing, or PostgreSQL runtime into a browser
bundle.

## Resource Operations

Generated `app.server(...)` routes can call typed resource helpers such as `Resource.create(...)`, `Resource.get(...)`, `Resource.query(...)`, `Resource.patch(...)`, `Resource.delete(...)`, and `Resource.increment(...)`. `increment(...)` is generated-runtime-only: route code declares the target resource, object identity, spec fields, labels, and numeric field, while the generated server batches increments and flushes them with create-on-miss and patch-on-existing-object semantics.

Server RBAC is inferred from direct helper calls. `Resource.increment(...)` requires `create`, `get`, and `patch` on the target resource.

## App-Scoped Entities

`@archimancy/archimancy/dsl` exports `entity(name, { spec, status })` as the schema-first definition shape for v0.3. Entities can be materialized honestly as Kubernetes control-plane resources with `app.crd(entity, { apiVersion, ... })`; the returned resource supports the same CRD actions, indexes, listeners, and permission inference as `sdk.crd(...)`.

`app.model(entity)` materializes application data through an explicit `TransactionalDatabase` provider. The v0.3 concrete storage-backed slice is Postgres/CNPG: generated artifacts include the database dependency, migration SQL, migration Job, generated runtime client, and diagnostics. Unsupported query/index/transaction/storage assumptions fail closed; archimancy does not silently treat CRDs as a hidden database.

## v0.3 Provider Boundary

`app.defaults(...)` and `app.provide(...)` bind capability interfaces such as `TransactionalDatabase`, `IndexStore`, `CounterStore`, `EventSource`, `Secret`, `Queue`, `ObjectStorage`, `HttpExposure`, and credential material. v0.3 supplies defaults for all of them, so native actors do not require custom provider wiring.

The defaults are deliberately bounded: Postgres/CNPG for models; Valkey for indexes; declared Kubernetes resources for buffered counters; Kubernetes watches for events; Secrets for secret material and credentials; a resourceVersion-safe ConfigMap queue capped at 1,000 messages and 64 KiB per message; ConfigMap-backed objects capped at 512 KiB each; and Ingress for HTTP exposure.

“Broad provider implementations” can also mean multiple production-scale adapters behind each contract—for example S3 and GCS, several hosted queues, multiple SQL databases, secret managers, and several gateway choices. v0.3 does not require that catalog: it requires one working zero-configuration default for every native interface. `defaultApplicationProviders` exposes those choices, while `app.defaults(...)` and `app.provide(...)` remain override points.

Archimancy v0.8 qualifies TypeKro 0.33.8 with Alchemy beta.74 and consumes its production Valkey,
Rook/Ceph, NATS/JetStream, Harbor, Hatchet, OpenSearch, Ory, and deployment
planning surfaces through the focused deployment packages. These are explicit
profile scale-up paths rather than unconditional defaults: operators and
durable storage have platform lifecycle prerequisites, while data claims that
cannot be reconciled safely by KRO remain direct-only. Keeping those lifecycle
prerequisites explicit preserves the bounded-application contract.

## v0.4 Durable Behavior

`command(...)`, `event(...)`, and the `EventLog` provider remain the versioned
durable-message foundation introduced in v0.4. Relational models derive direct
CRUD operations and typed committed lifecycle handlers; exceptional domain
behavior is an ordinary exported function over those handles. Both paths lower
into PostgreSQL command authority, declared transactional outboxes, bounded
generated processors, and JetStream transport. PostgreSQL owns idempotency and
durable results; JetStream is at-least-once delivery. See `docs/commands.md` for
ordering, missing-target, revision, recovery, and effect-boundary semantics.

`EventLog.jetStream({ provision: false })` retains its compatibility meaning: the
NATS installation and stream are external, so deployment verifies rather than
mutates them. To inject an existing NATS installation while assigning the
application lifecycle authority for only its declared stream, set
`streamOwnership: "application"` and choose
`streamRetentionPolicy: "retain" | "delete"`. The selected implementation plan
then lowers one `alchemy/JetStream/Stream` resource. An execution host may supply
an explicit typed physical connection binding for the selected implementation.
The maintained executor admits only compiler-issued graph/profile bindings and
complete apply/readiness requirements. A declared `connectionSecret` is resolved
at that effect boundary with exact Secret/key identity; values are never written
to the plan or Alchemy state. Ambient endpoint or credential discovery is not
accepted. A retained ownership marker and creation identity prevent cold adoption
or deletion of a foreign same-name replacement. Removing a `delete` stream never
removes the NATS server or unrelated streams.

`servers` accepts non-empty literal endpoints, required `config.env(...)`
string sources, or typed installation references. Configuration sources remain
unresolved in the authored graph and implementation plan, then materialize
through the selected graph's explicit configuration input. Portable installation
references remain symbolic under TypeKro authority until that deployment graph
resolves them; direct and local-process execution reject an unresolved marker.
This denial applies before adapter construction or connection in direct runtime
environment/default admission, generated publisher/processor/lakehouse readers
and native Stream connection validation, even
when only one array entry or a materialized configuration value is symbolic.
A missing required server value fails closed; URL, integer, optional, defaulted,
forged-source and Secret bindings are not accepted as JetStream server strings.
This reuses the existing EventLog provider and selected-configuration path and
does not add an environment lookup or fallback endpoint. Constructor, token,
raw `app.provide(...)`, defaults, and profile-branch admission enforce the same
non-empty structural contract. Profile selection materializes the active
branch's complete ordered server array and projects that exact array into the
bound command-processor runtime; inactive branch sources are neither required
nor resolved.

For local supervisor planning, `provision: false` preserves an exact concrete
external server binding and never creates or substitutes a NATS container. An
application-owned stream on that external server requires its admitted Alchemy
lifecycle; until that lifecycle is selected, local planning reports
`LOCAL_PROVIDER_UNRESOLVED` before any provider effect. Use
`streamOwnership: "external"` only when the caller owns the server, stream,
retention, consumers, and deletion.

## v0.7 Durable workflows and managed closures

`workflow(...)` is the sole public durable-execution declaration.

External-effect tasks may declare `providerAccounting: { alias:
Usage.providerAccounting }` together with `identity`. The typed capability is
then available at `context.providerAccounting.alias`. Its begin, uncertainty,
terminal, reconciliation, adjustment, and scoped-read methods are backed by
compiler-owned PostgreSQL authority. The retained partition is the exact
server-admitted `trustedContext.values.principalScope` (or the admitted
principal ID for personal work when that field is absent), never the rotatable
transport digest or workspace role; see `docs/workflows.md` for the security
and hashing boundary.
Function-native calls to ordinary operations, queries, providers, and child
workflows become compiler-owned retryable steps; applications do not declare a
task catalog or invoke `context.task(...)`. Workflow handles support direct
invocation, start, schedule, result observation, cancellation, and typed
signals. Direct ambient effects in durable orchestration fail compilation,
including effects hidden in captured module-local helpers.

Exact Billing changes and cancellations use
`BillingSubscriptionExactChangeInput` and
`BillingSubscriptionExactCancellationInput`. Callers capture the complete
`BillingSubscriptionTarget`, a stable logical `intentId`, and the authoritative
subscription row `expectedRevision` before admission. Billing reserves that
identity and revision atomically with the canonical request, then performs provider
I/O after commit. Repeating the same intent recovers its receipt; changing any
bound field or submitting a new intent against a stale revision fails before
provider work. See `docs/billing-exact-target-generation.md` for retained effect
compatibility and zero-replay recovery.

When a function-native workflow declares task capabilities such as `requires`,
`authority`, `objects`, `providerAccounting`, retry policy, or service identity,
that explicit effect boundary takes precedence over captured child-workflow
dependencies. The complete authored handler is lowered to one retryable task;
captured workflow calls remain injected task effects rather than causing the
handler itself to be classified as deterministic orchestration.

An explicit task service identity is authority for authenticated operations,
queries, actor calls, provider accounting, and function-native model writes.
Read-only model scopes, object-store credentials, and callable provider calls
do not consume that identity; they retain their admitted context and declared
provider/object authority instead.

Generated workflow-gateway admission imports Kubernetes token-review and lease
primitives through the focused `@archimancy/runtime-kubernetes/workflow-gateway-admission`
boundary. Applications declare the maintained runtime package; generated code
does not rely on its private Kubernetes SDK dependency being hoisted.

The initial provider is pinned Hatchet in PostgreSQL-only mode with CNPG and no RabbitMQ. Generated worker groups include a self-contained bundle, health, graceful drain, bounded slots, disruption policy, explicit egress, fixed replicas, and optional KEDA task-stat scaling. Hatchet is operational workflow authority; canonical application transitions still commit through the v0.4 PostgreSQL transaction boundary. See `docs/workflows.md`.

There are two distinct status ownership cases:

- CRDs declared by archimancy admit their status schema, and the Rust host is the authoritative status writer through validated `status` operations. This is the relevant substrate for downstream workload, replica, and failover APIs.
- A TypeKro root application CR is owned and reconciled by KRO. KRO currently derives that CR's status schema and projections from its ResourceGraphDefinition. archimancy must not race KRO by claiming the same status fields from a separate controller.

Generated jobs use a runtime-created ConfigMap as the durable concurrency and history store. The app ResourceGraphDefinition observes that ConfigMap through a KRO `externalRef`, decodes `archimancy-jobs.json` with CEL, and declares `status.archimancy.jobs` in the generated root schema. KRO is therefore the sole, authoritative root app-status writer; the generated reconciler does not request app-status RBAC or race KRO with patches.

## Decision inference

`ML.decision(id, { state, questions, calibration? })` (from `@archimancy/ml`) is a
typed profile of `ML.model()` for bounded judgments. Bind a provider to
`decision.model` with `application.provide`, then call `decision.decide(...)`.

```ts
const Match = ML.decision('record-match.v1', {
  state: type({ text: 'string' }),
  questions: {
    match: ML.question.choice({ instructions: 'Select the entry the text describes.', none: 'No entry matches.' }),
    sameKind: ML.question.boolean({ proposition: 'The text describes the same kind of item.' }),
    quality: ML.question.score({ instructions: 'Rate the evidence.', rubric: 'evidence.v1', bins: [/* { id, description } */] }),
  },
  calibration: { version: 'match-cal.v1', questions: { match: { temperature: 1.4, minimumProbability: 0.85, minimumMargin: 0.2 } } },
});
const result = await Match.decide({ state, candidates: { match: [{ id, description }] } });
```

- A `choice` is over the caller's candidate ids plus `none`; a `boolean` is over
  `true`, `false` and `unknown`; a `score` is over its bins plus `unknown`. Every
  answer is a complete distribution over exactly those options; anything else is
  `ML_OUTPUT_INVALID`, never a default.
- Each answer has the calibrated `distribution`, the provider's `rawDistribution`,
  its `margin`, and `selected` unless it `abstained` (below the declared
  probability or margin, or a tie). `none` and `unknown` are answers, not
  abstentions. What to do with an answer stays with the application.
- `result.identity` names the decision, question version, candidate set version
  (independent of candidate order), input digest, calibration version, examples
  version, and the model, artifact and model version that answered.
- `decision.examples(version, items)` gives typed, versioned labeled examples. Pass
  them to `decide` as demonstrations; use labeled results with
  `fitDecisionTemperature` and `evaluateDecisionAnswers` to calibrate and qualify a
  model per role.
- `decide({ ..., invocation: { id, journal } })` runs the call as one durable
  logical invocation. `createDecisionJournal(store)` reserves `id` atomically,
  runs one attempt and retains its outcome: the result, or the typed failure
  (provider failure, invalid output, timeout) with the attempt's receipt. A
  retry with the same id returns the retained result or rethrows the retained
  failure without calling the model. A reservation without an outcome (a crash
  or lost acknowledgement) throws `DecisionInvocationPendingError` and is never
  re-run; route it to review. Reusing an id with a changed state, candidate set,
  calibration or examples is refused. Use
  `createPostgresDecisionInvocationStore` from `@archimancy/runtime-postgres` for
  durable custody; `createMemoryDecisionInvocationStore` is for tests.
- `ML.localDecision({ endpoint, model, artifact })` serves a local open decision
  model over loopback HTTP (the SystemOne wire at `/v1/systemone`, as Torchcast
  serves it). It refuses any non-loopback or credentialed endpoint.
- `startLocalDecisionServer({ python, modelRoot, artifactDigest })` from
  `@archimancy/ml/local-decision-server` serves a pinned local Torchcast model root
  with the bundled engine (`python/torchcast_decision`, Apache-2.0, see its
  `NOTICE`). `localDecisionModelArtifact(modelRoot)` names the root by its weight
  checksums, serving settings and tokenizer; the server refuses any other root,
  verifies the weights before loading, downloads nothing, binds loopback only,
  serves one request at a time and exits with its launcher. `server.provider()`
  is the matching `ML.localDecision` binding.
- `decisionModelProvider({ model, serving, endpoint, locality? })` from
  `@archimancy/ml/decision-model` is the model-agnostic decision provider. Three
  parts stay separate. **Source:** `huggingFaceDecisionModel({ repo, revision })`,
  `directoryDecisionModel({ directory })` and `objectStoreDecisionModel({ store,
  location, prefix })` (with `createS3DecisionModelObjectStore` from
  `@archimancy/runtime-s3`) all yield safetensors weights plus config and tokenizer
  files; `resolveDecisionWeights(source, { cacheDirectory, digest? })` downloads
  only that unit, verifies every file digest, refuses weights without a declared
  license (model card or option), and names the model by the digest of its files
  (the same weights have the same digest from any source). **Serving:** a
  `DecisionServingAdapter` encodes one serving protocol and launches its server
  over the resolved local directory; `strandsDeciderServing` speaks Strands
  Decider's `POST /v1/systemone`, and a model with another protocol needs only a
  new adapter (`registerDecisionServingAdapter` lets a portable binding name it).
  **Mapping:** choice maps to choice (with `none` as a real option), boolean to
  `noul` and score to an ordered score; the Decider server has no unknown, so
  `unknown` carries zero mass and abstention is the decision's calibrated
  `minimumProbability`. The binding's artifact digest is the weights digest and
  its model version is `source@revision`; the provider's `model` manifest carries
  the file digests, license and sizes. `locality` selects the endpoint rule:
  loopback http (`local`), http in the cluster (`cluster`) or https (`remote`).
  `startDecisionModelServer({ weights, serving, port })` runs the adapter's
  server as a managed loopback process and returns the provider.
- Providers prove the contract with `applicationDecisionProviderConformance` from
  `@archimancy/ml/decision-conformance`.

## Permission Bundles

Every `sdk.crd(...)` resource exposes typed permission bundles for common Kubernetes operations:

- `Resource.permissions.read()` for `get`/`list`
- `Resource.permissions.watch()` for `get`/`list`/`watch`
- `Resource.permissions.apply()` for create/update/patch-style object writes
- `Resource.permissions.patch()` for JSON patch writes
- `Resource.permissions.patchStatus()` for status subresource writes
- `Resource.permissions.delete()` for deletes
- `Resource.permissions.finalize()` for finalizer subresource writes
- `Resource.permissions.manage()` for the full object/status/finalizer rule family

`sdk.watch(source).enqueue(target, options)` declares a bounded secondary watch. The source may be an owned CRD or a declared Kubernetes read resource; the target must be an owned CRD. In v0.4.1 the explicit mapper is `mode: 'all'`, with `source`, `operator`, or `all` namespace fan-out. The host watches the source and reconciles the bounded set of target instances without placing application-specific graph traversal in the framework.

Built-in bundles are available under `sdk.permissions.k8s.*`, and Events use `sdk.permissions.events.write()`. These helpers return plain Kubernetes RBAC rules that can be passed directly to `sdk.operator({ permissions })` or `app.server({ permissions })`.

## TypeKro Adapter

`typeKro.composition(operator, manifest, options)` adapts a compiled operator shape into a TypeKro install composition. `asComposition()` remains the precise lower-level alias.

The adapter provides:

- generated install resources
- direct and kro factory access
- CRD instance factories for owned CRDs
- `typeKro.operationTarget(graph, spec, options)` for values that can be passed directly to `ctx.apply()`, `ctx.delete()`, proxy `resource.apply()`, and proxy `resource.delete()`
- `typeKro.targetFactory(graph, options)` for reusable graph factories such as `const stack = tenantStack(tenant.spec)`
- `typeKro.inferRbac(graphOrTarget)` for fail-closed RBAC inference as a `Result`
- `typeKro.permissions(graphOrTarget)` for ergonomic RBAC rules, throwing if the graph or target cannot be inspected. Pass them at operator scope with `sdk.operator({ permissions })`, or keep them local to the handler with `sdk.withPermissions(handlerRegistration, typeKro.permissions(target))`.
- operation-target apply/delete rendering with reverse dependency ordering where TypeKro graph dependencies are available
- `typeKro.resource(factory, options)` for TypeKro resource factories whose returned resource instances expose addressed archimancy listener methods such as `deployment.on.updated(handler)`
- `typeKro.kubernetesComposition(...)` and `composition.listenerOperator(...)` for grouping TypeKro-backed instance listeners by composition
- explicit operator grouping overrides such as `deployment.on.updated(platformOperator, handler)`
- finite listener scopes through `Resource.instances([api, worker]).on.updated(handler)`
- selector listener scopes through `Resource.where({ namespace, labels }).on.updated(handler)`
- mixed-resource listener groups through `typeKro.resources([api, worker, service]).on.deleted(handler)`
- `cel` re-exported from the integrated package for TypeKro string expressions such as `ConfigMap({ data: { phase: cel\`${imageStatus.phase}\` } })`

TypeKro listener registration is instance-based. The adapter attaches `.on.*` to the resource returned by the bridged factory, captures concrete `metadata.namespace`/`metadata.name` when present, and emits those addresses into manifest watches. Selector and mixed-resource scopes lower to explicit watch metadata and generated RBAC when Kubernetes can enforce them. The factory itself does not expose `.on.*`, and unsupported predicates fail before artifact emission.

KRO validates ResourceGraphDefinition schemas before applying instances. Graphs that include custom resources from generated archimancy CRDs need those CRDs established before the KRO graph containing the custom resources is accepted; resolved archimancy TypeKro compositions pass those CRDs through TypeKro's public KRO prerequisite resource API.

The precise aliases `toOperationTarget()`, `asOperationTargetFactory()`, and `createGraphAdapter()` remain available for integration authors that need the lower-level adapter vocabulary.

Plain operator handler bundles should import operation-target helpers from `@archimancy/typekro-adapter/targets`, including `operationTarget`, `targetFactory`, `inferRbac`, and `permissions`. That subpath is intentionally lightweight and does not pull TypeKro install/deployment tooling into WASM handler bundles.

TypeKro integration is an optional package. Core SDK, compiler, manifest, and runtime contracts remain TypeKro-neutral.

## Capabilities

v0.3 supports a narrow HTTP JSON capability protocol with explicit idempotency requirements and SecretRef bearer auth. Other capability kinds, protocols, and auth descriptors fail closed.

## Stability

Before `v1.0`, TypeScript APIs and generated manifests may change. Runtime/handler compatibility is guarded by explicit manifest, handler ABI, runtime requirement, and host-import declarations.
