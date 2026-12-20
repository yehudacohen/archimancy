# Native Models and Live Queries (v0.6)

Generated query, search and PostgreSQL bindings retain the frozen portable
trusted-context schema from the authored declaration. Generated code validates
provider-admitted values with that schema-only contract; it never treats a
reconstructed callable as the original ArkType handle. The live declaration
continues to require `trustedContext(name, { schema: type(...) })`.

Archimancy v0.6 promotes provider-native objects into one small application-model contract. It does not
replace Drizzle, Kubernetes, ArkType, an identity provider, or a frontend router.

## Define relational fields once

Define tables, constraints, indexes, foreign keys, and relations in Drizzle. Register the schema and its
committed SQL migrations, then promote only the tables that participate in application semantics:

```ts
const Database = catalog.database.postgres('catalog', {
  schema,
  migrations: './drizzle',
  access: postgres.rls({ context: OrganizationId, column: 'organizationId' }),
});

const Card = catalog.model(cards, { name: 'Card', database: Database });
```

When the database uses `default: 'global'` because it mixes shared framework
tables with tenant-owned product data, declare the product boundary once on the
model. Automatic schema and module registration preserves the override:

```ts
const Card = model('cards', {
  id: field.uuid('id').primaryKey(),
  organizationId: field.uuid('organization_id').notNull(),
}, { access: 'required' });
```

With a global default, a request without the trusted scope runs without `SET LOCAL`
and follows only global invalidations. Required models retain forced
PostgreSQL RLS, so a scoped row remains unavailable without its admitted
context. A runtime connection must use a non-superuser role without RLS bypass;
the local PostgreSQL provider supplies that role. A required database default
still rejects the missing scope before opening a transaction.
Compiled migrations create the authority and operational observation tables.
Generated workloads verify those tables through their restricted connection;
they do not acquire table ownership by rerunning schema DDL at startup.

`Card === cards`: promotion preserves the original Drizzle table object. Ordinary application code uses
direct `Card.schema`, `Card.ref()`, `Card.create/update/delete`, `Card.on.create/update/delete`, relations,
and named views. A non-enumerable, immutable `$model` facet remains only for reflection and migration
compatibility. Drizzle table/column
identity, relation inference, Drizzle Kit discovery, aliases, native queries, and migrations remain
unchanged. `Card.schema.select`, `.insert`, and `.update` are derived ArkType views. They are runtime
boundaries, not a second persistence schema. A `$model` column collision, an unqualified composite identity, ambiguous
database, unsupported custom schema, or incompatible revision/access column fails before deployment.

Explicit composite identities are supported for native point operations when
`identity: ['principal', 'workspace', 'domain', 'operation'] as const` selects
exactly the complete physical primary key. Every component must be a non-null
PostgreSQL `text` or `uuid` column. The typed identity object contains exactly
those logical properties; UUID spelling is canonicalized. SQL predicates, locks,
conflicts, snapshots and lifecycle identities retain the complete physical key.
Partial/extra keys and identity mutation refuse before effects. Inferred
composite keys still require that explicit declaration. Scalar identity wire
bytes remain compatible. Managed status, search, relational query-context and
projection paths that have not qualified tuple identity refuse it explicitly.

Existing JSONB application models remain supported. Prefer them for control-plane-shaped records with
bounded framework queries. Prefer native relational models for joins, aggregates, provider SQL, and
ordinary application data. There is no automatic JSONB-to-relational migration.

## Relationships and integrity

Function-native bounded `Model.find({ where, limit })` reads and command-participant
queries accept integer limits from 1 through 101. A consumer selecting at most 100
records can request 101 and reject overflow before acting; the runtime retains the
sentinel row rather than truncating it. This does not add pagination, ordering or
new predicate semantics to participant queries. Existing admitted context, equality
filters, native row visibility and mutation boundaries still apply. For larger same-transaction selections inside `Model.edit`, use
`Model.findPage({ where, limit, cursor })` with pages from 1 through 100 and an
opaque continuation, retaining the same participant, filter and transaction.
Continue until nextCursor is absent, including after empty visible pages.
Applications own total quotas and overflow rollback; paging does not independently
establish a point-in-time snapshot under READ COMMITTED. See
[native participant paging](native-participant-paging.md) for lock footprint and
writer coordination. Use Drizzle views and declared budgets for larger relational
reads outside that transaction boundary.

Drizzle foreign keys and relations remain authoritative. Archimancy normalizes enough metadata for graph
edges, command participants, invalidation, projections, and diagnostics; it does not create a universal
relationship query language. `OtherModel.ref()` is an ArkType-compatible identity schema for
ArkType/CRD fields. A cross-provider reference is recorded as `reconcile-checked`, never as a foreign
key or cross-provider transaction.

`createApplicationModelContext(...)` exposes `get()` and `require()` for promoted Drizzle and Kubernetes
models with the same `{ identity, value, revision? }` snapshot. `require()` throws the typed
`ARCHIMANCY_MODEL_REFERENCE_MISSING` diagnostic. Kubernetes namespace access declarations compare an
admitted context value with a Namespace label before reading the resource; absent context, Namespace,
or label agreement fails closed.

## Trusted context, RLS, and authorization

Archimancy does not own tenants, organizations, membership, roles, or authentication. Identity/application
providers admit typed values; applications authorize operations; Archimancy propagates those values and
binds provider enforcement.

PostgreSQL access uses transaction-local `set_config(..., true)`, forced RLS, and `USING` plus
`WITH CHECK`. Public code cannot supply admitted values as query input. Pooled connections cannot retain
transaction-local context. A transaction installs its admitted context in one statement, once: later model
calls in it under the same context issue none, and a rollback to a savepoint taken before the install
installs it again. Durable commands, emitted commands/events, tasks, workflows, cursors, and
subscriptions carry the admitted context or its server-held digest. Administrative/global tables require
an explicit `access: 'global'` opt-out and should be audited by the application.

The scope-bearing application models bundled with Agents, Approvals, Artifacts,
Billing, Conversations, Documents, Evaluations, Integrations, Knowledge, and Usage
declare `access: 'required'` in their owning schemas. Applications can therefore
compose them into a mixed database without weakening their access boundary. This
declaration does not grant a user access or replace application authorization; it
requires the runtime to supply server-admitted scope and the database to enforce it.

A required-access model whose row policy intentionally exposes a subset of rows
across access contexts can declare change routing beside the table:

```ts
const Subject = model('subjects', columns, {
  invalidation: { sharedWhen: { field: 'visibility', equals: 'public' } },
});
```

Declared native `pgPolicy` modes retain PostgreSQL semantics: permissive grants
compose with OR; explicit restrictive policies narrow the permitted rows. A
required model keeps a permissive context-scoped baseline so a declared shared
SELECT or UPDATE-lock policy can expose public rows. Separate framework-owned
restrictive INSERT/UPDATE/DELETE policies constrain writes to the admitted
context. An AFTER UPDATE trigger also rejects changes to the scope column,
including relabeling performed by a BEFORE trigger. Public row visibility alone
does not admit a caller or authorize a mutation.

Framework migration verifies each write policy, the exact invoker function body
and the enabled whole-row AFTER UPDATE trigger. Conflicting existing objects or
undeclared policies refuse; migration does not replace them silently. An exact
existing permissive scoped baseline is preserved. An existing restrictive
baseline needs an explicit application-owned forward migration before this
composition can be adopted. Existing migration history and admission checks
remain authoritative. These guards do not protect against a privileged database
owner deliberately changing enforcement after migration.

This predicate controls invalidation delivery only. PostgreSQL policy remains the
read and write authority. Generated CRUD evaluates complete locked preimages and
returned postimages; direct `changes.invalidate(...)` calls must provide both
`before` and `after`, using `null` for an absent row. A matching transition writes
the ordinary access-scoped record plus a shared `invalidate` record with no row
identity, revision, or changed-field detail. Private-to-private changes never
advance the shared stream. Snapshots and writers acquire the access-context stream
before the shared stream so public transitions cannot deadlock live readers.
Direct transactions may contain raw Drizzle writes that the framework cannot
inspect before application code locks rows. An access-controlled database therefore
reserves the shared stream conservatively before entering every direct transaction
handler. This keeps one lock order even when a handler mixes scoped and shared models.

## Direct mutations, committed lifecycle events, and revisions

Conventional model behavior is available from the declaration alone:

```ts
Post.create.beforeCommit({
  transaction: { models: [Account] },
  events: [PostPublished],
}, async (post, input, context) => {
  // Transaction-authoritative authorization, validation, derivation, and outbox work.
});

Post.on.create('fan-out-post', processorOptions, async (created, context) => {
  // Retryable post-commit processing of the typed committed snapshot.
});

await Post.create(input);
await Post.update({ identity: postId, patch });
await Post.delete({ identity: postId });
```

`beforeCommit` runs inside the authoritative PostgreSQL transaction and cannot perform external effects.
It may call a compiler-captured relational view when that view uses the same
database authority. Generated processors hydrate that view from its normal
authorization and implementation callbacks and execute it on the active
transaction. Module constants, immutable helpers, and imports are captured
transitively; unresolved, mutable, dynamic, or cross-authority dependencies fail
compilation before emission.
`on.create/update/delete` consumes the same versioned transactional outbox used by explicit domain events;
it inherits replay, stable event idempotency, bounded concurrency, retry, and dead-letter behavior. Essential
initialization belongs in database defaults or `beforeCommit`, never in a fallible post-commit handler.

A declared transaction model is fenced, not only read. Reading a related row takes
its fence shared and the row `FOR SHARE`, so many commands may check one row
(a policy every write reads) together, while a writer of that row (its fence, then
the row) waits for them. A write locks its row `FOR NO KEY UPDATE`, and a delete
`FOR UPDATE`: an edit keeps the row's key, so child rows may still check their foreign
keys against it while the edit is open. A create's row is written before
`beforeCommit` runs, and PostgreSQL checks its foreign keys by locking each referenced
row. When the referenced table is a declared transaction model, the command takes
that row's shared fence before the write, so declaring a parent you read in
`beforeCommit` keeps one lock order against a delete or key change of the parent
instead of deadlocking with it.

A read you will follow with an edit of the same row must be a read for edit. Two
transactions that both read a row shared and then both edit it would each wait for the
other. A read for edit takes the row's fence exclusively and the row `FOR NO KEY UPDATE`
up front, so such transactions take turns instead. The framework reads for edit wherever
the program says it may write: `Model.edit(identity, closure)` reads its own target for
edit, and in a compiled callback (a route, workflow task, feed page, agent tool, stream
processor, `Model.operation` handler or `Model.edit` closure) every model the callback may
edit, insert or delete is read for edit, and a parent such a write references is fenced
exclusively. A model handed to a helper the compiler cannot follow counts as one the
callback may write; a model it only reads stays a shared read. In a `Model.operation`,
`application.command` or `beforeCommit` handler, a participant written through
`context.models.<Name>` (create, patch, delete, or handed to a helper) is read for edit as well.
Where the compiler cannot see the write, as in a helper that receives the whole `context`, read
for edit with `get(ref, { forEdit: true })`. A shared read, or a
child write's shared foreign-key fence, followed by an edit of the same row in one
transaction is refused every time with `archimancy-command-fence-upgrade`, which names the
read and the edit.
No `.actions({...})`, command registry, `$model` lookup, or second row schema exists in the public
authoring path. Exceptional non-CRUD behavior is an ordinary function containing
`Model.edit(identity, closure)`. The framework trigger that references the function supplies its
schema, authority, identity, and placement; committed domain facts are emitted explicitly through the
same transaction.

When one invariant spans several promoted models in the same transactional
database, use `atomicApplicationNativeModelEdit(primary.edit, identity,
participants, closure)`. The compiler admits write participants only when their
runtime database and connection authority match the primary. The runtime checks
that every declared participant is installed in the active transaction before
the closure runs. `Model.insert(value)` creates a participant row through that
same transaction; the ordinary `Model.create(value)` remains a separately
admitted command operation.

The edit closure may accept a second `context` argument. Its `now` value is the
runtime-owned ISO evaluation time retained on the durable command, while
`commandId`, `attempt`, and `id(scope)` provide stable operation/retry identity.
One immutable context is shared by the primary closure and nested participant
edits. Transaction retries reuse the same time; a separately admitted operation
gets its own envelope time. Caller input cannot set this context, and using it
outside a managed durable operation fails closed.

An awaited same-database child operation may read the exact outer row through a
declared participant `get(...)`. That read observes the outer operation's latest
staged snapshot, so a child authorization policy can validate the value it will
commit with. The outer handler still begins with the locked pre-update value and
must capture it before patching when it needs original-state evidence. Broad
participant queries and nested mutation of that same staged identity fail closed;
unawaited continuations lose the staged read capability when the owning handler
returns. Child failure rolls the outer row, child row, durable result and outboxes
back together, while duplicate delivery replays the one recorded result.

Processor context—not the domain payload—carries transport identity: stream version and sequence, stable
event idempotency, the opaque admitted-context digest, the gateway-established principal, and admitted
trusted values with reserved identity keys removed. Raw trusted values are hydrated only for generated
server-side processors; public replay and SSE consumers never receive them.

Normal Drizzle reads remain normal. Writes that must drive durable results or live invalidation use a
direct revision-safe model mutation, an exceptional named operation, or
`context.transaction(Database, ({ db, changes }) => ...)`. The existing
transaction kernel atomically owns domain rows, command inbox/result/history, transitions, event and
command outboxes, and generic model changes. Duplicate delivery returns the recorded result; stale
revisions become a durable conflict; handler failure rolls everything back; cross-database atomic work
fails closed.

Raw or external SQL is not magically observed. Call `changes.invalidate(Model)` when affected identities
are bounded, or `changes.reset(Model)` when they are not. A future CDC adapter may provide another honest
authority; v0.6 never guesses patches from arbitrary SQL.

## Migrations and recovery

Native relational deployment requires `app.database.postgres(..., { migrations })`. The compiler
deterministically combines sorted committed SQL with framework tables, indexes, and RLS; verifies an
optional immutable digest; packages executable SQL in the immutable OCI artifact; and emits a retry-bounded PostgreSQL Job
using a Secret-backed URL and advisory lock. Missing files, empty migration directories, digest drift,
oversized bundles, and missing migration authority fail compilation. The migration history makes a
completed digest idempotent. Author migrations remain responsible for PostgreSQL operations that cannot
run transactionally; recover those according to the authored migration's own procedure, then rerun the
same immutable digest or publish a corrective migration.

An optional committed-SQL lane may depend on installed framework tables:

```ts
const database = application.database.bind('records', {
  provider: recordsProvider,
  schema,
  migrations: {
    path: './drizzle',
    afterFramework: { path: './conversions' },
  },
});
```

The same declaration is supported by `application.database.postgres`. Sources
execute in sorted file order: ordinary files, framework installation, then
`afterFramework` files, under the existing advisory migration lease and history.
Directory sources retain the existing depth-first traversal of sorted entries;
phase-bearing artifact admission uses that same ordering, not a flattened re-sort.
Both paths use the existing SQL loader and statement-breakpoint enum preparation;
there is no callback, second executor or copied framework bootstrap. Each file's
transaction commits its remaining statements and history together; a preceding
failure stops the chain. Enum preparation may already be committed, exactly as
in the ordinary lane. Recover by replaying the identical committed SQL, not by
editing applied files. History keys must be unique across both lanes. After-lane
source digests include their phase, so moving an applied file to or from the
ordinary lane conflicts even when its SQL bytes are identical.

The optional outer `migrations.digest` pins the complete source/framework bundle.
`afterFramework.digest` pins `sha256(JSON.stringify({ phase: 'after-framework',
application: orderedSources }))`, where each ordered source is `{ key, digest }`
and its digest hashes `application-after-framework\0<key>\0<sql>`. Ordinary
declarations retain their exact source digests, history keys, lock and SQL bytes.
Models sharing one physical authority must declare the same paths/digests/lane;
separate declarations cannot evade this by choosing different source directories.

Kubernetes workload readiness follows its compiled database-consumer membership.
A workload using two native authorities must wait for both required migration
Jobs to succeed; an unrelated authority must not become its prerequisite because
it appears first in a namespace. Co-located workloads retain the union of their
explicit artifact members. Migration Jobs do not acquire accidental dependencies
on each other. Missing or ambiguous membership and required Jobs outside the
workload namespace fail compilation. This orders new workload creation only;
retained writers still require their owning stop/drain and migration authority
before recovery execution, retry, table retirement and target activation.

Phase-bearing provider artifacts use `archimancy.postgresMigration/v1alpha2`, with
ordered source phases and `execution.frameworkPlacement =
'between-source-phases/v1'`. Ordinary artifacts remain v1alpha1. Kubernetes
phase-bearing migration manifests use `archimancy.migration/v1alpha2` and explicit
after-lane source/digest/order metadata. Earlier readers must reject these new
versions; stripping phase metadata is not a compatibility conversion. The new
reader rejects missing/reordered phases, phase-bearing v1 metadata and changed
phase/content digests. Source tests and emitted SQL do not prove live PostgreSQL
recovery, retained nonempty conversion or exact downstream artifact adoption.

### Source-qualified native migration participant — unreleased candidate

The current source candidate extracts the existing canonical native-operation
registration for an inert migration participant; it does not start an application
server or stream worker. A compiler-bound operation, actual ESM byte digest,
mapping digest, selected database authority, source-history entry and source-row
fingerprint must all match a signed current administrative invocation. The owning
canonical authority runtime checks both receipt currentness and fresh grant
restrictions before and after awaited handler work and before completion. Its
authorization observations share the owning transaction, including rollback and
nested/concurrent context isolation. Missing admission never selects the ordinary
command's optional no-receipt behavior.

The candidate `postgres-jsonb-text/v1` fingerprint hashes exact PostgreSQL
`to_jsonb(source_row)::text` UTF-8 bytes, bounded to256KiB, with UTC timezone,
hex bytea, ISO/YMD dates, ISO8601 intervals and `extra_float_digits=3`. The checker
restores these settings on every read, including after authored callbacks. Do not
parse the server text into JavaScript or hash driver-decoded `Date`, numeric or
binary values: those representations can lose precision. This is a versioned
source pin, not permission to transform rows or infer private scope/rights.

The mutable authoring candidate retains the original Drizzle table as schema
authority. Its lazy `recovery.operations` callback closes over the subsequently
promoted model. TypeScript cannot infer an unannotated callback in this recursive
database/model initializer; give it the explicit return type
`ReturnType<ApplicationDatabaseRecoveryOptions['operations']>`. Return1–128
distinct existing typed native mutation handles, not string selectors. Do not cast the
model or substitute a string operation selector. The source candidate now
connects a versioned managed Job through the existing OCI lane. Its request,
verification and trusted-context keys are three explicit typed external Secret
bindings; there is no assumed application-wide context-key name. All references
and the selected database configuration enter the immutable workload identity.
This is not yet a supported retained migration authoring promise.

The unreleased declaration now explicitly uses
`archimancy.nativeMigrationRecovery/v1alpha2`. Its canonical JSON
`archimancy.postgresMigrationMapping/v1alpha2` binds the exact `tables` universe
(schema/table/identityColumn, including empty tables) and1–128 ordered
`participants` (unique key, registered operationId, audience, exact source and
optional fact/row retirement). A handle may own several rows, but unknown,
duplicate or omitted source identities do not establish completion. The selected
artifact is `archimancy.postgresMigration/v1alpha4`; its private request carrier is
`archimancy.postgresMigrationRequest/v1alpha2` with bounded per-participant signed
requests. Older ordinary v1/v2 SQL/history/enum bytes remain unchanged. Old
single-operation draft authoring or mapping is not silently upgraded.

ONE owning transaction locks and observes every declared table with PostgreSQL
`row_security=off` error-on-filter semantics, not an RLS bypass. It restores
enforcement before current authorized native execution and refuses invisible,
unlisted, duplicate, changed or over-budget source data. It rechecks every
participant's current rights and actual successful target/archive/fact
correspondence before a snapshot marker commits. Later failure rolls back all
target writes, archives, held facts, row retirement and completion. The bounded
limits are128 total rows,256KiB per server-rendered row,8MiB observation and2MiB
private requests. Plain data uses a versioned lossless archive and successful
owning target-result pin in the existing private history's nullable JSONB
`recovery_data`; conflicting type/default/schema refuses atomically. It never
fabricates a historical fact. Retired reopen requires that exact durable
correspondence under fresh authority, not absent rows or a count.

The same mapping has an optional per-table descriptor:
`retirement: { policy: 'source-table-after-snapshot-correspondence/v1',
ownerRole, schemaDigest }`. The compiler also seals the complete current model
table list from the selected graph; neither mapping nor private requests select
that protection set. Native-create rights or DDL privileges alone are not
retirement authority: every signed administrative participant must bind the
entire exact coverage, including empty tables. All mapped rows of a retiring
table require the precise row-retirement policy.

This restricted candidate uses deterministic five-second-bounded ACCESS
EXCLUSIVE locks in the same snapshot transaction. Its ONE owning catalog
fingerprint hashes exact PostgreSQL JSONB text (`sourceTableStructure/v1alpha1`)
with retained object OIDs, database/schema identity, actual table/schema/row-type/
TOAST ownership and ACLs, columns/defaults, primary/unique/check constraints,
ordinary simple indexes, RLS flags and sorted actual dependency edges. Statistics,
row counts and rewrite counters do not enter the digest. Only exact table-owned
intrinsic objects and outgoing references to its schema or built-in types/
functions/collations/access methods are admitted. Dependency codes `a`/`i` alone
never grant deletion. Sequences, extensions, views, triggers/rules, foreign keys,
inheritance/partitions, generated/identity columns, policies and unsupported
indexes refuse; current native and framework/authority relations are protected.
Missing catalog visibility refuses rather than adding privileges or falling back.

After actual row/result/archive correspondence and emptiness, the runtime
rechecks current authority and structure before each qualified `DROP TABLE ...
RESTRICT`. Versioned bounded structural archives/table markers and final snapshot
correspondence live in the existing history in that same transaction. Late
failure or revocation rolls back target writes, archives and all row/table drops.
Fresh-authority reopen requires exact final/table markers, archived structure,
all owning results and actual absence; recreated names or partial/corrupt proof
refuse without redispatch. No CASCADE, IF EXISTS success shortcut or arbitrary
afterFramework SQL is supported.

The owning command context's candidate `recoverFact(event, mappedPayload,
source)` takes the opaque `context.recoverySource` supplied only by that admitted
phase. The mapping binds the declared event and original ID/time/body columns.
An explicit body format preserves text bytes or exact PostgreSQL JSONB text;
JSONB storage is not relabeled as original wire bytes. Schema validation applies
separately to the mapped payload. The existing outbox records original identity,
microsecond time, body/digest, source/mapping pins and current recovery causation.
Its private `withheld/v1` disposition is excluded by the actual owning relay and
is not inserted into public replay or returned as a new command event. It never
manufactures `published_at`. Exact correspondence is retained in the existing
migration history and checked on replay. Outside-phase JSON cannot mint the
source capability, and ordinary `emit` still creates a new occurrence. Capture
typed event definitions from supported module scope, just as for ordinary
before-commit events; a definition hidden inside a test/caller closure is not a
new generated-runtime capture mechanism. The opaque source also binds the exact
owning command registration, not another nested command with the same message ID.
Recovery also requires the compiler-registered event ID, name and version;
retaining an ID while changing its contract refuses the whole transaction. The
kernel validates and persists the registered definition, not a handler-supplied
lookalike.

The optional mapping `retirement: { policy:
'source-row-after-correspondence/v1' }` is a bounded source-row candidate.
Default recovery still withholds deletion. Single-row fact recovery requires a held fact and no staged
downstream commands. The exact PostgreSQL source-row text is archived privately
alongside its body/digest before deletion. The real successful native result,
fact and source/intent/current-command correspondence are checked under lock;
current canonical authority is checked before and after the precise row DELETE.
The deletion and an existing-history retirement marker commit together or all
roll back. Replay after deletion requires those actual archives/results/markers,
the original admitted-context digest and current authority. Source absence by
itself permits neither completion nor redispatch. The original result snapshot
is pinned independently of later legitimate target updates.

This policy cannot delete another row, table or scope, run arbitrary retirement
SQL, establish writer quiescence, or prove full snapshot coverage. Recovery plus
`afterFramework` remains refused; structured table retirement above is the only
candidate table lane. The authored owning policy must independently verify private scope,
rights and retained outcomes; the framework does not infer a provider receipt
from a pending string, absent metadata, schema completion or archive presence.
The neutral request regression reuses the actual maintained request create
operation and explicit known-zero attempts; unsupported/unknown provider history
is refused. No notification store or alternate request API is added.

The existing OCI emitter has a migration-only candidate closure for pinned
Node22-Alpine and PostgreSQL17-Alpine inputs on the same build platform. Both
image identities and exact executable/SQL payload bytes enter the new identity;
ordinary callers retain their old identities. A build-time `node --version` and
`psql --version` check refuses missing runtime dependencies instead of installing
packages. Emission tests do not prove image ABI compatibility or execute a Job.

Selected workload execution/image closure, real PostgreSQL exclusion, complete
multi-kind retained request/outcome and source-coverage retirement,
independent source review and exact consumer replay remain open.
Neither the framework schema nor a successful current native command is an
authorization to retire legacy data or redispatch an unknown effect.
Actual application/event/notification writer stop/drain and retained external
outcome evidence must precede ANY live recovery observation/conversion and remain
effective through retries, retirement and activation. SQL exclusion, Secrets,
catalog pins and Job readiness do not supply that evidence. The generated Job
does not yet consume such an orchestration guarantee; live execution remains held.

For a scoped native table, framework migration enables and forces RLS. If the
committed application migration already installed exactly one public,
permissive, all-command policy with the same admitted-context column and
setting, the framework preserves it. It accepts the direct equality predicate
and the stricter `NULLIF(current_setting(...), '')` form. If no policy exists it
creates its own. Multiple policies, a broader predicate, different roles or
command coverage, or changed checks fail the framework migration before its
digest is committed. This avoids an extra permissive policy while preserving
an application-owned retained policy identity.

## Public queries, cursors, and reset

The ordinary model-native form is `Model.view('name', ...)`; it installs a typed direct operation such as
`Post.timeline(input)` while still declaring ArkType input/output, application authorization,
trusted-context requirements, read dependencies, and hard time/result/row budgets. `app.query('name.v1',
...)` remains the explicit versioned form for a query that is not naturally owned by one model. Query
code uses normal Drizzle, and the gateway accepts direct operations rather than requiring `$model`
lookups or manually repeated identifiers.

An included module may return a two-argument `Model.view(options, handler)`
operation from its schema callback. Exporting that returned operation from the
application entrypoint publishes that exact query on the browser facade and
public gateway while retaining its inferred internal receiver, authorization,
scope, transports, reads, and budgets. Other callback-owned operations remain
private unless they are separately exported.
The first implementation is authoritative snapshot plus invalidation/requery, not inferred SQL deltas.

The HTTP/SSE gateway authenticates each request, admits context, invokes application authorization,
signs opaque query/input/context/authorization-scoped cursors, limits concurrent subscriptions, audits
admission/reset/close, and periodically rechecks authorization. Expired, tampered, cross-context,
wrong-version, retention-gap, or stale-authorization cursors reset safely. Snapshot and change sequence
share a repeatable-read handoff, so an update between SSR and subscription is not lost. Browser events
carry an explicit monotonic provider sequence; duplicate/out-of-order events cannot regress state.

PostgreSQL outbox streams are explicit versioned contracts with retention, partitioning, replay, and
authorization. `createPostgresApplicationStream` performs bounded, schema-validated, context-digest-
scoped replay. PostgreSQL is the durable authority; JetStream remains at-least-once delivery.

## React and TanStack Start

`@archimancy/client` contains the browser-safe store and HTTP/SSE transport. `@archimancy/react` uses
`useSyncExternalStore` and has no router dependency. `@archimancy/tanstack-start` is only the Nitro/Vite
adapter; a normal Start route loader calls `Post.timeline(input).snapshot()`, serializes that snapshot,
and hydrates the shared React store without a duplicate fetch. The same client, provider, and hook work
under React Router or another Vite host. Transport acknowledgement, durable result, model
revision, workflow progress, and Kubernetes reconciliation are separate fields; never present broker
acknowledgement as completed domain or reconciliation work.

## Analytical projections

`app.projection()` consumes a replayable stream. The ClickHouse provider is disposable derived state:
stable event ID plus row index makes writes idempotent, checkpoints are explicit, lag is measurable, and
reset performs a full replay. PostgreSQL/outbox remains authoritative; no exactly-once claim crosses
PostgreSQL, transport, and ClickHouse. TypeKro provisions or binds the ClickHouse operator and cluster.

See [`../examples/chirp-start`](../examples/chirp-start) for the combined shape: direct `Post.create`
and `Post.homeTimeline` operations, typed committed lifecycle processing, a domain event promoted into a durable stream, resumable UI
invalidation, rebuildable fanout and hourly analytical projections, a workflow, and a Kubernetes policy
operator in one application graph.

## Troubleshooting checklist

- Promotion failure: verify one primary key, an optional non-null string revision, `$model` collision,
  registered schema membership, and supported Drizzle-to-ArkType columns.
- Empty/cross-context reads: verify provider-admitted context, RLS setting/column, Namespace labels, and
  application authorization separately.
- Migration failure: inspect generated digest, Job logs/status, Secret URL, drift diagnostic, and authored
  nontransactional SQL before retrying.
- Revision conflict: re-read the authoritative snapshot and deliberately retry with its revision.
- Missing reference: surface `ARCHIMANCY_MODEL_REFERENCE_MISSING` in CRD status; do not manufacture a row.
- Cursor reset: obtain a new snapshot; never decode or transfer cursors between principals or contexts.
- Outbox lag: inspect unpublished rows and transport health; durable rows remain replayable.
- Direct write absent from UI: emit explicit invalidation/reset or move the write into an observable
  transaction. This is expected, not eventual CDC.

JSONB-backed bounded selections pass object containment predicates through the
provider JSON encoder. Native relational selections keep column equality
predicates. Both paths are covered by an owned PostgreSQL regression with 101
matching records and a nonmatching record; this is not authorization or downstream
workflow-recovery qualification.
