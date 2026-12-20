# Durable model operations

## Deploy a product on shared EKS

Use the product's selected profile and the published platform outputs file.
The plan command compiles the product against those bindings and writes the
product plan and workload bindings to the output directory.

The platform publishes its outputs at `/archimancy/<platform>/outputs` as a
small pointer to standard-tier parts under `/archimancy/<platform>/outputs/parts/`,
each pinned by version, with the document's digest, so the outputs can grow past
one parameter's size limit. `archimancy platform-outputs` reads one version of the
pointer, verifies its parts against the digest and writes the document; the
version it prints identifies that exact document.

```sh
archimancy platform-outputs arn:aws:ssm:us-east-1:123456789012:parameter/archimancy/example/outputs \
  --aws-profile staging-reader --version 11 --out platform-outputs.json
archimancy deploy --profile aws-platform --platform-outputs platform-outputs.json --plan-only
archimancy deploy --profile aws-platform --platform-outputs platform-outputs.json --aws-profile staging-deployer --context staging
```

Apply verifies the explicit AWS account and Kubernetes context. The product
uses its retained ECR repository for immutable ARM64 images. Alchemy sets up
the product roles, waits for the compiled migration Jobs, then applies and
waits for the workload grants before starting the application workloads.
A changed migration revision gives the grants a new Job identity.

## Check a product's plan against the cluster facts

A plan-only product deploy can also record its plan inputs, so the framework can
replay them with newer code before any family is packed:

```sh
archimancy deploy --profile aws-platform --platform-outputs platform-outputs.json --plan-only \
  --instance kubernetes/staging/application.yaml --record-plan-fixture ../plan-fixtures/staging
```

The fixture holds the compiled application's JSON outputs (no code bundles), the
compiled product spec and its peers, the instance and the platform outputs. It
lives wherever the product keeps it. The framework's gate replays every configured
fixture: it recompiles the product plan, renders the tenant's compositions and the
application's deployment graph, then checks placement (the stable capacity's taint
and selector, ServiceAccounts, the tenant namespace), the namespace quota at the
rollout peak (replicas plus surge, Jobs, init containers, LimitRange defaults) and
Kubernetes API reachability (egress to the `kubernetes` Service in
`cluster.serviceCidr` and to every control-plane range, as the VPC CNI evaluates
policy before the Service address is translated). It makes no cloud call.

Store a fixture once so every host that runs the check replays the same bytes.
The key ends in the fixture's content digest, which a fetch verifies:

```sh
archimancy plan-fixture-publish ../plan-fixtures/staging s3://example-artifacts/consumer-plan-fixtures \
  --account-id 123456789012 --region us-east-1
# prints s3://example-artifacts/consumer-plan-fixtures/<product>/staging/<digest>.tar.gz
ARCHIMANCY_CONSUMER_PLAN_FIXTURES=s3://example-artifacts/consumer-plan-fixtures/<product>/staging/<digest>.tar.gz \
ARCHIMANCY_CONSUMER_PLAN_FIXTURE_ACCOUNT=123456789012 AWS_REGION=us-east-1 bun run check:consumer-plans
```

`ARCHIMANCY_CONSUMER_PLAN_FIXTURES` lists directories or `s3://` locations,
separated by commas or whitespace. Fetched fixtures are cached under
`~/.cache/archimancy/consumer-plan-fixtures` (`ARCHIMANCY_CONSUMER_PLAN_FIXTURE_CACHE`).
Credentials come from the standard chain: `AWS_PROFILE`, or a cloud job's own
identity. `ARCHIMANCY_CONSUMER_PLAN_FACTS` names a newer platform outputs file to
check against instead of each fixture's own.

## Profile-selected retained Kubernetes build output

For a v0.9 application with an authored `local` assembly profile and concrete
typed provider bindings suitable for Kubernetes emission, build retained artifacts
before any deployment:

```sh
bun run archimancy build src/application.ts --typekro --composition-name app \
  --profile local --output-retention retained \
  --retained-output-budget-bytes 734003200
```

The profile is the sole optional assembly-policy selector; do not pass a
legacy `--target` or installation discriminator. `build --typekro` emits
Kubernetes artifacts; `--profile local` selects the authored bindings and does
not change that output mode. A reached native Docker database binding without
a Kubernetes connection projection remains refused. This selected-profile build
omits the optional handler `.js.map` physically while retaining JavaScript,
WASM, runtime artifacts and the immutable 700 MiB retained-output guard.
Default and other-profile builds still emit the required physical map and
fail closed if it is missing. An ApplicationHost must first have its own real
Vite server artifact manifest; a compiler inventory does not prove an owned
PostgreSQL/JetStream runtime or a customer journey. See the
[profiles and concrete provider bindings RFP](rfp-v09-profiles-and-concrete-provider-bindings.md).

For a selected native Local cohort, use the public API-owned development route:

```sh
bun run archimancy dev src/application.ts --profile local \
  --composition-name application --no-portal
```

The development command compiles for Local execution internally, admits the
complete selected cohort through the development API, and owns startup, source
updates, recovery and awaited teardown in one Alchemy lifetime. The native route
requires complete authored PostgreSQL physical inputs and admitted provider
bindings; a compile-only endpoint or provider readiness alone does not satisfy
application readiness. It does not fall back to a separate supervisor when
native admission fails. A built web application must provide its actual Vite
server artifact; a standalone managed ApplicationHost is emitted from its
selected application gateway.

By default `dev` prints a compact view: one line per resource as it is created
or updated (`✓ <resource> created`), a `Done:` summary per apply, the Ready
line, the route map and a `Processes (N):` list (one line per process with its
kind and logical name, read from the run's process manifest). The application's own stdout and stderr are printed as
written. Archimancy runtime records (JSON lines whose `event` is in the
`archimancy-` namespace) that an application process writes to stdout, the
deployment runtime's informational logs, the build's artifact paths and
TypeKro's emission warnings are left out. `dev --verbose` prints all of them,
with every Alchemy transition (`pending`, `creating`, `created`, ...). Every
resource transition is printed once in both views. An explicit
`TYPEKRO_LOG_LEVEL` always wins.

`dev --retained-output-budget-bytes <bytes>` sets the retained output budget
for both the initial Local build and the native controller's compile. The
default is 700 MiB. The CLI uses the native host's 2 GiB maximum. Choose the
budget in bytes from the application's measured generated output and the host's
available capacity.

A Local provider with an authored external Secret reference can use the same
API-owned protected-source path through an explicit host manifest:

```sh
bun run archimancy dev src/application.ts --profile local \
  --protected-credential-sources /absolute/private-host/sources.json
```

```json
{
  "apiVersion": "archimancy.localProtectedCredentialSources/v1alpha1",
  "profile": "local",
  "sources": [{
    "reference": { "apiVersion": "v1", "kind": "Secret", "namespace": "neutral-system", "name": "neutral-provider", "key": "token" },
    "path": "/absolute/private-host/token"
  }]
}
```

The manifest contains references and canonical absolute file paths, never
credential values. Its profile must equal the already selected profile; it
cannot select another branch. The owner-only manifest is regular, single-link,
0600 beneath a canonical owner-only 0700 directory, at most 1 MiB with 1..64 unique
reference/path mappings. `.env` names cannot serve as this manifest. Credential
files retain the existing API capture rules (including owner 0600/0700 custody
and 64 KiB limit). The CLI captures metadata only and forwards the original issued
source objects. The selected API issuer still requires exact reached Secret
references, rejects unused/changed inputs and owns every credential byte read
under its current lease. Paths and values do not enter graph, HTTP admission or
configuration-environment substitutions.

An application-owned provider (`lifecycle: 'application'`, constructed inside a
workload) declares where each credential comes from with `source: secret.env(NAME)`:

```ts
defineApplicationProviderRuntime(Token, {
  implementation: 'neutral-client',
  validate: accepts,
  credentials: {
    clientSecret: {
      secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-client' },
      key: 'client-secret',
      source: secret.env('NEUTRAL_CLIENT_SECRET'),
    },
  },
  construct: async ({ credentials }) => createClient(credentials.clientSecret),
});
```

Locally the value is entry `NAME` of one protected env-format file:

```sh
bun run archimancy dev src/application.ts --protected-credential-file "$HOME/.config/neutral/credentials.env"
```

The file follows the same custody rules (owner-only 0600, single link, at most
64 KiB, beneath a canonical owner-only 0700 directory). Lines are `NAME=value`,
optionally `export NAME=value`; blank lines and `#` comments are skipped, and a
value in matching single or double quotes is unquoted. There are no escapes,
interpolation or inline comments. The CLI captures metadata only. The Local root
reads the declared entries before a workload starts, registers them for log
redaction, and the constructing workload reads its own entries; no other entry is
read and no value enters configuration, plans, proofs, environment or errors.
Refusals are typed: `LOCAL_PROTECTED_CREDENTIAL_SOURCE_FILE_MODE_INVALID`,
`_PARENT_INVALID`, `_FILE_MISSING`, `_FILE_INVALID`, and, when read,
`_ENTRY_MISSING: NAME`, `_ENTRY_DUPLICATE: NAME`, `_ENTRY_EMPTY: NAME` or
`_FORMAT_INVALID: line N`. A declared entry without the option refuses with
`LOCAL_PRIVATE_CREDENTIAL_FILE_REQUIRED`. A changed file is refused, not reloaded.
A Secret without a namespace is in the application namespace. On Kubernetes the
same declaration makes the operation host's `NAME` the Secret key's data, as an
Installation `hostEnvironment` credential source does; external members cannot
use `secret.env` because their Secret lifecycle is externally owned.

These options are Local-only and incompatible with login/status/reset/legacy
transitions. Mapping capture occurs once before compilation; it is not automatic
credential reload. Cancellation joins an already started capture and withholds
new captures/compilation; filesystem stalls are not bounded by a JavaScript timer.
A changed mapping requires closing the original lifetime and
opening a new selected session. Default commands without this option keep their
existing behavior. Source/neutral tests and exact artifact/consumer qualification
are separate from this documented source contract.


Legacy `dev --status` snapshots do not represent API-owned Local sessions.
When retained native-operation state is present, the command refuses the legacy
readback instead of reporting a missing supervisor file as a stopped application.
Use the active Builder session for live API-owned status. This check reads only
custody metadata; it does not open a controller, recover a session or turn stored
records into current readiness proof. Legacy supervisor snapshots remain readable
when no native-operation custody is observed.

The default iteration tier is `qualification`. Experimental `--dev-tier query-body`
uses the running Local application's artifact inventory to rebuild workers that
consume changed callbacks or modules. Eligible callbacks can use member slots.
Changes to schemas, grants, providers or topology take the full checked path.
The running Local session owns the selection, claim and Ready transition.
Identity, status, reset and legacy-transition commands use their existing
options. See [Local development iteration](local-development-iteration-sprint.md).


Promoted Drizzle models derive durable `Model.create`, `Model.update`, and `Model.delete` operations directly
from the table declaration. PostgreSQL owns idempotency, durable results, revisions, history, and the
transactional outbox. JetStream provides acknowledged at-least-once delivery; a broker acknowledgement is
not a completed operation result.

`Model.deleteMany({ identities })` is the same delete operation over up to 100 distinct rows. One call runs in
one transaction (the caller's, such as a `Model.edit`, or its own): each row is the single delete, in row-key
order, so it runs `Model.delete.beforeCommit`, emits its `deleted` event and replays row by row when the call is
retried. The delete grant covers it. A refused, missing or repeated row refuses the whole batch. Delete larger
sets in bounded batches, one call per batch. `Model.delete` and `Model.deleteMany` work in every callback context:
routes, feed pages, workflow tasks, agent tools and stream processors, on a model reached directly or through a
record passed to a helper. Through a feed page, agent tool or record they run the model's delete command nested in
a feed page's transaction, and as their own durable command elsewhere; inside a `Model.edit` that path refuses
(`archimancy-model-delete-inside-edit`), so delete the edited row with `target.delete()` and other rows after it.

A write nested in a feed page records no command of its own. The page records each item it handles, and each
page, resync completion and retire step commits with the cursor that moves past it, all in the page's transaction.
A crashed page rolls back with its writes, and a committed item is never handled again in its generation, so a
per-write inbox and result row would never be read. A `Model.edit` given an explicit `idempotencyKey` inside a
feed page keeps its own record, because that key can name the same work across deliveries.

The PostgreSQL command kernel compares replay input with the original inbox's
JSON value using Canonical JSON v1 before returning either success or rejection.
Object key order does not change that value; array order and additional fields
do. Reusing an operation identity with different input fails without returning
the prior payload. Successful replay returns the original committed model
snapshot and revision, not today's model row. A retained success without its
original snapshot is unavailable and fails closed; reading current state is not
a recovery substitute.

A `Model.edit` (or model command) is the unit to batch many writes in. Its
nested `Model.create`, `Model.update` and `Model.delete` calls run in its
transaction and write their rows, history and events, but no inbox row or result
of their own: the outer edit's one inbox row and result admit the whole batch,
a failing member rolls all of it back, and a replay of the edit returns its
original result without running any member again. A nested operation that
declares its own `idempotencyKey` still records and replays itself. Prefer one edit per unit of
business work (one per incoming record, or per page of them) to one command per
field or child row.

Protected retained results cross the existing `result-read` authority boundary
inside the owning SQL transaction before success, rejection, or input-match
information is exposed. A missing revalidator fails closed; denial returns a
bounded `archimancy-command-result-read-denied` error without the prior payload and
does not replace the original result. Unavailable authority remains an error,
not a new rejection or a reason to resend under another operation identity.
Durable receipt evidence uses Canonical JSON v1 over the actually persisted
JSON value, so omitted and `undefined` optional fields agree while owner,
grant, expiry, input and trusted-context differences remain significant.

Native edits retain the admitted trigger's Canonical JSON v1 bytes and SHA-256
digest, rather than an inferred empty edit input. HTTP includes its plain input,
path parameters and query fields; tasks and agent tools include validated input;
processors include the actual event or frozen batch input. This is business
evidence only: payload scope fields do not supply trusted identity or authority.
Bytes are captured before the callback, so its mutation of an input object
cannot redefine the original receipt. Older native edit records containing only
`{}` do not prove input equality and conflict with the new evidence; they are not
silently adopted or resent under a fresh operation identity.

Serial target locking uses the physical table and canonical target identity,
not the handler name or logical model alias. Different writers of the same
absent target therefore share an advisory lock without an initializer INSERT.
Declared transaction participants use that same physical key for point reads,
insert, patch and delete, including missing point reads. This lets an ordinary
callback observe absence and choose an explicit participant insert without a
framework-created placeholder row. Participant lifetime is rechecked after
each advisory wait before subsequent SQL. Range queries do not provide this
point-absence guarantee.

Canonical-assigned native HTTP write routes obtain a separate `result-read` receipt before durable lookup. Public/application-policy routes retain current-writer admission.
Permissions and grants may declare `authorizationUse: 'result-read'`; omission
retains invocation authority. A reader receipt cannot authorize execution or
pre-commit effects. Retained replay verifies the original caller, operation,
catalog, target and trusted context before comparing original submitted input.
A new operation obtains writer authority only after business locks and a fresh
retained-result read. Reader revocation after a lock wait prevents that writer
admission. Bounded reader-only grants are refused until read reservations are
qualified; lookup does not reserve or consume invocation grants.

An existing global native model can serve as the actual public fence primary,
with private models accessed through declared `get/insert` participants. The
unique edited model owns the inferred boundary regardless of participant capture
order. The public row is locked before private change scopes; private primaries
retain their existing scope-first order. All eligibility writers must use the
same physical fence and lock hierarchy. The framework does not create a product
fence or grant permission through an absent row.

Use the existing edit callback with the explicit protected-clock option:

```ts
await PublicFence.edit('catalog', async (fence, context) => {
  const previous = await PrivateState.get(identity);
  const recordedAt = await context.recordingTime();
  // Apply effects only to the identities read/locked above.
  if (!previous) await PrivateState.insert({ ...identity, recordedAt });
  return { recordedAt };
}, { recordingTime: 'database', idempotencyKey: operationId });
```

The optional edit `idempotencyKey` binds the business operation independently of
a transport delivery/header. Use the original operation UUID for this key;
identical submitted input can then replay with a fresh transport ID without
writer policy or clock recapture. Without a key, an edit (or insert) is identified
by its delivery, its row and its call order in the invocation: a second edit of
the same row in one route, task, feed page, agent tool or stream delivery is its
own write, and a retried delivery replays each write in the same order. When the
writes a callback makes depend on data its own earlier writes change (a purge
loop, say), pass a key derived from the work instead. Keys are
nonempty, trimmed strings of at most 256 characters; closed options are captured
once. A nested edit may reuse its owning key but cannot replace it. The emitted
HTTP, task, agent and stream model facades share tuple-aware point/snapshot,
insert and option forwarding.

`recordingTime()` reads PostgreSQL `clock_timestamp()` once after settled
business locks, truncates it to milliseconds and returns canonical UTC. It
seals the business-lock phase: new identities, range locks and pending reads
are refused. The protected option requires capture before mutations, emitted
or sent effects and successful business outcomes. Fixed kernel rejection settlement does not confer business authority. Nested edits inherit protection;
a legacy edit cannot acquire it later. Escaped callbacks cannot retain clock
or participant authority. A new SQL retry receives a fresh clock; retained
replay returns its original result without reading a clock. `context.now`
remains the envelope time for existing code.

Framework-owned history, inbox/result and outbox metadata use the
captured time. Application Drizzle columns receive it only through the declared
callback; an `updated_at` spelling does not grant framework ownership. Historical
recovered envelopes retain their original source time; later publication and
transport observations keep their own timing. The deterministic in-memory
model test adapter has no PostgreSQL clock and refuses this capability.

Declared permissive Drizzle policies retain their ownership predicates: the
compiler's additional scope policy is restrictive when any supplemental policy
is permissive. With only restrictive declarations, it remains the permissive
framework baseline. Catalog verification requires that exact mode; an existing
unsafe permissive combination refuses migration rather than being rewritten.

The generic source controls do not qualify the original first-record financial
writer. Original public-fence concurrency/RLS, exact packed consumer execution,
independent review and product authorization remain required. A missing primary
still refuses; use a real existing public fence and explicit participant insert
rather than a private initializer placeholder.

## Unambiguous HTTP wire input

Public command requests use strict UTF-8 JSON with unique decoded property
names in each object, including objects nested in arrays. Escape-equivalent
names such as `"value"` and `"val\u0075e"` are duplicates. The same name in
different objects is valid; names are not case-folded or Unicode-normalized.
Duplicate names, invalid syntax/UTF-8, comments, trailing commas and nesting
deeper than 128 objects/arrays return `400 { "error": "invalid_json" }` before
schema, key, authentication/admission or effect callbacks. Input/property names
are not echoed in the rejection.

`maxRequestBytes` remains the existing positive safe-integer byte budget
(default 1 MiB). Bodies are bounded while streaming, even without a trustworthy
Content-Length; overflow returns `413 { "error": "request_too_large" }`.
Transport abort interrupts a pending body read; best-effort cancellation cannot
delay a known rejection. This does not cancel an already admitted durable
command. Query POST/GET input and stream-subscription bodies share the same
decoded-name rules. Unique-name JSON values retain normal ECMAScript parsing
semantics and continue through the existing schema and authority checks.

## Conventional lifecycle

Use the conventional operation for CRUD-shaped facts and attach transaction-authoritative validation or
derivation with `beforeCommit`. React to the committed fact with the corresponding typed lifecycle handler:

```ts
const Account = application.model(accounts, { name: 'Account', database: Database });

Account.create.beforeCommit({
  history: true,
  events: [AccountChanged],
}, async (account, input, context) => {
  if (context.principal?.id !== input.id) throw new Error('Account identity must match the principal.');
  account.patch({ spec: { joinedAt: context.now } });
  context.emit(AccountChanged, { accountId: account.id, changedAt: context.now });
});

Account.on.create('initialize-account', {
  processor: { replicas: 1, concurrency: 8 },
  retry: { maxAttempts: 5, deadLetter: true },
}, async (created, context) => {
  // created.value, created.identity, created.revision, and context are typed.
});
```

Create events contain the committed value; update events contain `previous` and `current`; delete events
contain the previous value and a typed tombstone. Lifecycle processing shares the same versioned event,
transactional outbox, replay, bounded processor, retry, and dead-letter machinery as explicit events.

The table remains the Drizzle table by identity. If a native table member collides with a convenience name
such as `create` or `on`, the Drizzle member wins and the complete model API remains available through the
symbol facet:

```ts
import { applicationModelFacet } from '@archimancy/archimancy';

const model = Account[applicationModelFacet].api;
await model.create(input);
model.on.create('initialize-account', options, handler);
```

## Ordering and missing targets

- Serial execution acquires an authoritative target-scoped PostgreSQL transaction lock before reading or
  changing the model.
- Concurrent execution uses an optimistic revision predicate. A conflict rolls the transaction back and
  reruns deterministic work under its bounded retry policy.
- Operations for different identities can overlap; serialization is target-scoped, not processor-wide.
- A rejected missing target produces a durable, replayable `targetMissing` result.
- An initializer creates a missing target inside the same transaction.
- A fallback route changes the effective target inside the same model; history and outboxes refer to that
  effective target.

Conventional CRUD operations select safe framework defaults. A genuinely exceptional operation can declare
different ordering or missing-target semantics explicitly.

## Exceptional domain behavior

When CRUD, a task, or a workflow does not describe the behavior, export an ordinary function whose
model-authoritative boundary is `Model.edit(...)`:

```ts
export async function rotateRecoveryCodes(input: typeof RotateRecoveryCodes.infer) {
  return Account.edit(input.accountId, async account => {
    const result = rotateCodesDeterministically(account, input);
    await account.update({ recoveryCodesRevision: result.revision });
    RecoveryCodesRotated.emit({
      accountId: account.id,
      revision: result.revision,
    });
    return result;
  });
}
```

The route, event handler, workflow step, tool, or other framework trigger that references this function
supplies its schemas, authority, placement, and stable boundary identity. There is no public
`.actions({...})`, `.action(...)`, or `Model.on.command(...)` registry.

## Domain operations

When the behavior is a named operation that callers retry, that can end in a typed refusal, and whose
outcome must be kept, declare it on the model it mutates:

```ts
export const ActivatePlan = PlanState.operation('activate', {
  input: type({ request: { accountId: 'string', expectedGeneration: 'number.integer >= 0', versionId: 'string.uuid' }, '+': 'reject' }),
  record: PlanActivation,            // the retained receipt; its create is this operation
  rejections: ['version-unavailable', 'already-active'],
  fence: 'request.expectedGeneration',
}, async ({ request }, context) => {
  const plan = await context.target(request.accountId, current => ({ previousVersionId: current?.versionId ?? null }));
  const version = await PlanVersion.get(request.versionId);
  if (!version) context.reject('version-unavailable');
  if (plan.value?.versionId === request.versionId) context.reject('already-active');
  plan.update({ versionId: request.versionId });
  return { outcome: 'activated' };
});
ApplicationOperator.can(ActivatePlan);
```

The operation is the create of its record model. The record identity is the operation identity and the
idempotency key: the command kernel replays the original outcome for the same identity and input and refuses
the same identity with different input. The command input is exactly `{ <record identity>, ...input }`, closed,
so callers cannot submit outcome or stamp columns.

Around the handler the framework owns:

- the stamps, for the record columns that exist: `requestDigest` (canonical SHA-256 of the request),
  `operatedByPrincipalId` (the admitted principal; required when the column exists), `operatedAt`
  (`context.now`), `generation`, `outcome` and `rejectionCode`;
- the generation fence: `context.target(key)` locks the target row and, for a fenced operation, rejects
  `stale-generation` or `generation-exhausted` before domain checks run; success writes `generation + 1`;
- one staged target write (`target.update(patch)`), applied after the handler returns success and discarded
  on a rejection; `observe` names record fields describing the observed target, kept whatever the outcome;
- typed rejections: `context.reject(code, fields?)` ends the operation with a declared code that is committed
  as the outcome, so the caller and the audit see the refusal instead of a failed command; rejection rolls back
  a SQL savepoint around the handler so any writes to other models, staged target patches, declared `context.emit(...)`
  events, and follow-up commands attempted before rejecting are atomically discarded while the rejected receipt commits;
- ownership: direct create/update/delete of the record and of the target are refused
  (`ARCHIMANCY_MODEL_OPERATION_OWNED`); only operations write them.

The retained receipt read is opt-in and keeps product read authority:

```ts
export const ActivationReceipt = PlanActivation.view(
  { ...applicationModelOperationReceipt(PlanActivation), database, authorize: authorizeOperatorRead },
  (input, context) => readApplicationModelOperationReceipt(PlanActivation, input, context.database(database)),
);
```

It answers `{ status: 'retained-operation', operation: <record row> }` or `null`, with timestamps in ISO
form. The row needs no re-validation on read: only its operation writes it.

New receipt models may also opt in to `applicationOperationReceiptColumns(...)` from `@archimancy/archimancy/drizzle`
to add the standard framework-stamped columns (`outcome`, `operatedAt`, `rejectionCode`, `operatedByPrincipalId`,
`requestDigest`, optional `generation`, and a nullable `payload` column that is automatically stamped `null` on
rejected receipts). Existing receipt models that do not spread this helper keep their exact declared schema with
zero migrations.

An operation without a kept outcome remains an ordinary named function with `Model.edit(...)`.

## Transactional outboxes

Declare explicit domain events under `events` or `transaction.outbox`, and follow-up operations under
`transaction.commands`. Handlers use `context.emit(...)` and `context.send(...)`; undeclared contracts and
schema-invalid payloads fail before commit.

```ts
Post.create.beforeCommit({
  history: true,
  events: [PostPublished],
  transaction: { models: [Account], commands: [CreateNotification] },
}, async (post, input, context) => {
  context.emit(PostPublished, { postId: post.id, authorId: post.value.authorId });
  context.send(CreateNotification, notificationFor(post), {
    targetKey: post.id,
    idempotencyKey: context.id('publication-notification'),
  });
});
```

Event and command relays use stable message IDs. A crash after publish but before database acknowledgement
safely republishes the same ID.

## Processor runtime image

Inferred processors are bundled into content-addressed OCI images built from a multi-architecture,
digest-pinned Node runtime. Applications that mirror or harden their runtime can override the base through
processor options; handlers sharing an inferred processor must agree on the same base. The generated
manifest records the base, OCI recipe, source digest, and resolved workload image. Processor source is never
transported through an executable ConfigMap.

SIGTERM and SIGINT join one processor shutdown outcome. Successful exit waits for
admitted commands, the outbox relay, the event transport and authority clients to
drain; a second signal cannot turn an unfinished or failed drain into success.
The final relay heartbeat is removed after the relay joins. These local shutdown
semantics do not establish a retained migration fence or prevent a controller
from restarting the processor; deployment cutover must prove those separately.

## Transaction effect boundary

Transactional hooks may use their target, declared transaction-scoped models, deterministic computation,
`context.now`, `context.id`, and declared outboxes. Generation rejects ambient I/O, wall-clock/random
globals, dynamic code, and Node-global escape routes. The runtime also installs an async-context membrane
over ambient network and process escape points. This is a supported callback contract, not a hostile-code
sandbox. External work belongs in durable tasks or follow-up operations outside the database transaction.

## Versioned providers

Provider packages can define new interfaces without editing the core provider union:

```ts
const WorkflowEngine = defineApplicationProvider<HatchetProvider>({
  interface: 'WorkflowEngine',
  version: 'v1alpha1',
  guarantees: ['durableTasks', 'durableWorkflows'],
  accepts: isHatchetProvider,
});

application.provide(WorkflowEngine, hatchetProvider);
```

The application graph records provider contract versions, requirements, guarantees, implementation
identity, and compatibility surface.

Callable provider packages also declare their generated-runtime boundary once.
Applications still only provide the implementation and call the injected method;
they never wire environment variables, Secret keys, readiness metadata, or a
provider SDK into each handler:

```ts
export const AcquisitionProvider = defineApplicationProvider<Acquisition>({
  interface: "AcquisitionProvider",
  version: "v1alpha1",
  runtime: {
    bind(implementation) {
      return {
        env: { ACQUISITION_ENDPOINT: implementation.endpoint },
        secretEnv: {
          ACQUISITION_TOKEN: {
            secret: implementation.credentialSecret,
            key: "token",
          },
        },
        readiness: {
          dependencies: [implementation.credentialSecret],
          condition: "the selected provider credential is projected",
        },
      };
    },
    operations: {
      acquire: {
        module: "@example/acquisition/runtime",
        export: "acquire",
        access: {
          kind: "provider",
          operations: ["connection.use", "network.connect"],
        },
      },
    },
  },
  accepts: isAcquisition,
}).named("primary");

const acquisition = application.inject(AcquisitionProvider);
await acquisition.acquire(input);
```

`runtime.bind` runs while the graph is authored and may return only public
runtime configuration, resource references, and readiness metadata. The
compiler emits the public static operation export and projects Secret values
only into workloads that actually call it. Profile and deployment-target
selection remain graph data and are lowered by the framework.

## HTTP runtime mutation identity

Function-native HTTP operations use their authenticated runtime route and support
the same `useMutation` entry point as commands:

```tsx
const create = CreateObjectiveApi.useMutation({
  idempotencyKey: input => input.objectiveId,
});
await create(request);
```

Retain the request identity and exact input before submission, and reuse them after
an uncertain response. HTTP acknowledgement means the handler returned; it does not
prove that a launched workflow completed. Runtime hooks therefore retain
`durableResult: 'unknown'` and `observation: { state: 'notDeclared' }`. Use the
application's exact retained status query for durable recovery. `reset()` clears
local presentation state and does not cancel or undo the server operation.

Runtime hooks reject command-only `commandId` and `expectedRevision` options. The
underlying runtime transport also accepts an optional per-call `idempotencyKey`;
it takes precedence over configured headers. Calls without one retain the existing
generated-key behavior, which alone is insufficient for lost-response recovery.

## Browser command identity rehydration

`applicationCommandIdentity(handle)` returns the immutable JSON-safe command,
command ID and client idempotency key for an already-submitted command. A browser
driver may carry that record across the DOM boundary and call
`ApplicationCommandClient.rehydrate(identity)` on the owning client. If the
command is still tracked, rehydration returns the original handle object. After
a reload or driver handoff, it creates an unresolved handle for that same identity;
`refresh()` uses point reconciliation and never calls `submit`.

Rehydration rejects a command ID already tracked with another command or key.
`isApplicationCommandHandle(value)` verifies nominal provenance owned by the
client package; copying a handle's structural fields does not copy that authority.
Client-created handles are frozen before publication. Their identity, snapshot,
refresh, subscription, and disposal operations remain closed over the private
client entry while its state can continue to advance.
Disposal is idempotent and removes state only when the exact entry and handle are
still retained. It also retires the handle's provenance, so a stale handle cannot
reconcile or erase a later rehydrated identity.
The server still authorizes and resolves the exact persisted identity, so this
client API cannot fabricate durable command authority.


### Physical point serialization in the command kernel

Serial commands and explicit transaction participants now share the physical
table/identity advisory lock before a point read or insert/patch/delete. Missing
rows therefore retain a fence without an initializer side effect. Logical model
aliases and distinct handler bindings use the same key. Reacquisition still runs
SQL and checks the active participant after each wait. Staged own-target reads
keep their existing scope; range queries do not acquire predicate locks.

The physical key is the only fence key: one advisory lock per target and
transaction. This source correction reuses the parked owning implementation; it
does not release composite promotion, first-record native edit, protected SQL
time or independent current receipt reads. Those public contracts and real
restricted PostgreSQL/current consumer qualification remain separate.


### Durable command authorization evidence

Retries compare the JSON value actually persisted by the existing admission
writer using Core Canonical JSON v1. Receipt evaluation IDs and admission
observation timestamps retain their existing exclusions. Owner, authority,
context, grants, target, input and expiry remain significant; array order stays
significant. An optional undefined field is absent in stored JSON and therefore
does not create a false conflict on a later retry. Non-record, malformed, cyclic
or unserializable evidence fails comparison.

This is correspondence of admitted evidence, not admission from a DTO or hash.
It does not add independent reader authority, change a role, permit replay after
revocation or establish the full protected-time/composite aggregate contract.


### Native protected transaction candidate — source integration in progress

The current source candidate joins the original SQL attempt, including nested
edits, through one private recording-clock frame. Participant point locks bind
the physical table and complete identity, including absence. A completed range
read records selected point identities but does not provide predicate/phantom
isolation. Complete participant writes stay registered through their final SQL
and ownership check. Unawaited accepted work prevents commit and is joined on
retirement; it does not become detached application work.

Pure query/page argument validation happens before provider dispatch. Invalid
arguments can be caught without poisoning the transaction; an accepted provider
or ownership failure remains sticky. PostgreSQL savepoints have matching private
checkpoints. Rolling back a clock first captured after a savepoint loses the
business lock/time frontier permanently in that attempt: only fixed kernel
rejection settlement remains possible. A new transaction retry starts fresh.
A clock captured before that savepoint remains bound to its earlier held locks.

Protected time is not yet supported for managed-lifecycle model graphs: those
paths refuse capture until their additional lifecycle decision locks are part
of the frontier. Existing unprotected managed operations retain their behavior.
`context.now` remains envelope time. Captured time is used by owning durable
metadata only after successful capture; a rolled-back capture is not reused.

Independent generated HTTP result lookup is limited to canonical-assigned
native write routes. A current canonical backing grant is mandatory; a public
classification, stale principal role, receipt DTO or digest is not authority.
Public/application-policy routes retain their original current-writer admission.
Reader receipts cannot authorize new writes. Writer policy and original input,
identity, catalog, target, context and persisted receipt checks remain separate.

This section describes the complete source candidate. Ordinary source gates,
restricted PostgreSQL concurrency/RLS, exact new artifacts and original consumer
adoption remain separate evidence. It grants no runtime or release qualification
and does not relabel historical neutral serving results to this descendant.
