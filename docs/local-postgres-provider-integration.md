# Local PostgreSQL provider integration

Status: implemented authoring/planning and private fresh-execution source slices,
experimental; awaiting integration review. The constructor, native contribution
bridge and API-owned borrowed-claim path have focused fake-provider evidence;
model connection provenance is implemented. The compiler-to-executor dispatch
now preserves exact in-process compiler issuance and reaches the maintained
Alchemy executor's first read-only provider observation. The configured private
controller now connects fresh native dispatch to that same borrowed authority;
this source integration is not permission for public application startup.
Canonical CLI lifecycle convergence and physical qualification remain incomplete. This is
not an acceptance receipt for the application-authoring stabilization goal.

The required public-operation authority boundary is frozen in [the local native-provider supervisor operation design](rfp-v09-local-native-supervisor-operation.md). Until its single-epoch, retained-state handoff protocol is accepted and implemented, the public command must remain fail closed; neither the generic supervisor nor the native executor may be used as a fallback for the other.

The accepted topology is CLI → API → Archimancy runtime/provider components;
the CLI initiates requests and the API owns the operation authority. For a
provider actually selected on the user machine, its API/runtime endpoint is
local to that provider; the remote API does not call back into local Docker.
The current CLI requests admission from the configured API-side operation
controller. Its compiler issuer rederives the complete selected cohort; the
server owns the atomic operation store, CAS authority and borrowed execution
claim. Runtime capabilities are projected only from that verified operation,
not from a caller-supplied proposal or readiness Boolean. The unused CLI proposal
and record validators have been removed; neither was a runtime authority or
retained-state compatibility codec.

Admission/status perform no provider effects; admission can persist its blocked
record through the existing atomic CAS. The HTTP API exposes no execution action.
The private controller captures source/state coordinates before asynchronous
setup, keeps the host configuration environment live for compiler reissuance,
and closes newly opened storage if authority setup fails. Private dispatch uses
the existing pending/receipt CAS; interruption remains unknown after restart.
Retained migration cannot activate through this fresh-only method.

The CLI never executes from a fresh blocked marker. It also refuses ready native
state before runtime-capability/provider reads: native readiness alone cannot
authorize the independently leased generic supervisor. Every owned application
resource/process must first join the same API operation. These are explicit
remaining lifecycle gates, not an external-provider fallback.

These source paths do not qualify released-v0.7.1 retained handoff, complete
generic-supervisor lifecycle participation or real provider/SQL readiness.
Those remain independent prerequisites for the corresponding active execution
journey; an API request or focused fake-provider test is not their proof.

The [profiles and concrete provider bindings RFP](rfp-v09-profiles-and-concrete-provider-bindings.md) specifies `Database.postgres.local()`. It constructs an unresolved `local-postgres` implementation of `TransactionalDatabase`. Existing `Database.postgres()` retains its CloudNativePG behavior. The native provider owns a retained Docker volume and an application-owned container; it is not an external database or a Kubernetes cluster.

```ts
const database = Database.postgres.local({
  context: config.env('LOCAL_POSTGRES_CONTEXT'),
  image: config.env('LOCAL_POSTGRES_IMAGE'),
  maxConnections: 240,
  administratorCredential: secret.env('LOCAL_POSTGRES_ADMIN'),
  runtimeCredential: secret.env('LOCAL_POSTGRES_RUNTIME'),
});
application.profile('development', profile => {
  profile.provide(TransactionalDatabase, database);
});
```

The no-argument form leaves execution inputs unresolved. The authorized execution boundary must supply an explicit Docker context, qualified image digest, reserved port, physical resource identities and private administrator/runtime credential artifacts. There is no ambient Docker-context or image fallback. Omitted credential references require execution-owned generated credentials retained with the deployment. Authoring does not read or generate credentials. Existing native bootstrap uses the `archimancy` database and separate restricted runtime role; arbitrary database names are not exposed by this constructor.

A concrete profile may declare `Database.postgres.local({ context, image, physical: { port, containerName, volumeName }, administratorCredential, runtimeCredential })`. The `physical` declaration is an exact, public Docker identity/host-port claim, not a reservation, Secret, endpoint or mutation grant. It rejects extra private fields and invalid or equal names. Aliases of one implementation reuse the same declaration. The selected plan/graph must agree with the authored image and physical identity; internal native cohort preparation requires both a pinned image declaration and the complete physical declaration for every selected implementation, rejects substituted execution inputs and overlapping host ports even across logical contexts that may alias a daemon. An image bound through a typed config reference still needs exact resolved contributor provenance. Existing no-argument application source stays valid but cannot issue this execution preflight. Private bootstrap paths and credential values remain execution-owned; they never enter the public graph.

The private API execution capability carries exact compiler-branded plan,
requirements and selected-binding objects alongside the already digest-bound
resource materialization. A source-owned dispatcher—not a caller callback—joins
those objects to the borrowed operational lease and maintained native Alchemy
executor. Compiler-selected external providers with no physical contribution
remain explicit in the complete requirements artifact but are outside the
native PostgreSQL effect receipt. No public route invokes this dispatcher yet.

An additional internal read-only SQL observation now requires the exact in-process selected cohort, complete retained identities and matching private artifact paths. It reobserves actual Docker daemon/container identity before and after connecting through each private runtime credential, checks that the connected `archimancy_runtime` login is non-superuser, cannot bypass RLS or create roles/databases, inherits no roles, has no memberships and has `row_security=on`, then returns only a typed non-secret loopback endpoint/role observation if **every** sibling passes. SQL errors and credential values are withheld. This is a bounded runtime-role check, **not** proof of each application-owned RLS policy, a Secret issuance, a persisted endpoint grant, an owner-fenced apply, public CLI startup, or v0.7.1 authority transfer. No live Docker/SQL evidence was produced in this source slice.

Physical graph selection carries the exact assembly binding of every concrete
profile provider. Local supervisor planning honors that already selected
implementation and configuration even if the semantic provider retains an
older profile descriptor for credential provenance. The descriptor's inactive
branches are not a second deployment selector; a request for a different
profile fails closed. An unselected legacy-only provider continues to resolve
its declared branch for compatibility, without gaining a fallback branch.

The local development command must admit both plans before starting any
provider: the supervisor plan's resource validation and the canonical
`ApplicationPlan`'s error diagnostics. A graph can yield an empty, otherwise
well-formed supervisor plan while its semantic database or Secret requirement
is incompatible or unresolved. That is a failed startup, never a ready
zero-resource application. The same canonical-plan gate applies before a
source reload can replace a healthy running plan; the previous supervisor
remains intact on a failed candidate. Warnings alone do not block startup.
Until the native contributor's explicit context, qualified image, reserved
port and private credential artifacts are routed through a maintained local
execution boundary, selecting `Database.postgres.local()` in `archimancy dev`
reports `LOCAL_PROVIDER_UNRESOLVED` before startup. A graph with no model
consumer must not report readiness merely because canonical requirements are
empty. The distinct `Database.postgres()` implementation can be supervised
locally, but is not an alias for this native provider or its retained-state
contract.
An inaccessible live local supervisor owner is not a stale lease: signal-zero
`EPERM` preserves the other process's lease and state, including when two
test operators use the same project root under different sandbox permissions.
For required selected provider dependencies, the API-side operation authority
must also check required `secret.env(...)` sources before supervision and before a
reload/reconcile may replace the active plan. Only the environment variable's
presence is tested; values are not written to graph, plan, diagnostics or
logs. Inactive profile branches and unconsumed optional providers do not
acquire startup authority. An unavailable required source reports
`LOCAL_SECRET_SOURCE_UNRESOLVED`, while a present source remains subject to
the provider's normal runtime/transport admission. The independent Builder
may remain reachable with failed application state until bounded abort, but
it cannot label the invalid application or provider runtime ready.

Native contribution admits the normalized required-policy identity emitted by
public authoring: kind/default/column/setting plus context name/source/trust.
It accepts no live schema, trusted value or credential in that metadata, and it
rejects additional fields or a global default. The exact selected graph preserves
this identity; model/query/stream access and migration SQL continue to use the
original constructor-owned policy. Acceptance is not SQL authority or evidence
of live tenant isolation.

For an application with provider-admitted scoped data, `Database.postgres.local({ access: postgres.rls({ context: Scope, column: 'scope' }) })` accepts only a required policy. `Scope` must be a `trustedContext(...)` handle with an ArkType parser declaration. A callable's prototype and its own `toJsonSchema()` report are not validation authority: the factory checks ArkType's parser emission independently and freezes an isolated **supported** portable schema contract. Validation snapshots the admitted JSON value before calling an authoring parser, validates both input and output against that contract, and rejects an output with a different canonical JSON v1 identity—even if both are valid strings or objects. It returns the canonical snapshot of the admitted value, not the caller object or a parser-supplied replacement; a non-enumerable `toJSON()` that would serialize a different scope fails closed. The relational context captures and freezes admitted values once, keeping application context, managed schema-only closures, change-scope digests and relational `SET LOCAL` on the same authority. Later caller mutation fails closed before a new transaction or SQL rather than silently switching authority. Canonically equal object representations are permitted, but a parser cannot mutate the admitted object in place. The relational runtime preflights required context before opening a transaction, including before a read snapshot's first isolation statement, and installs only that checked value. Genuine ArkType predicates may further narrow the structural set; unsupported portable keywords fail closed. This does not make user-authored context values into authenticated identity evidence. `application.database.bind('records', { provider, schema, migrations })` may omit redundant `access`: it adopts the constructor's validated live trusted-context schema for reactive query/stream contracts and relational `SET LOCAL` validation. If binding access is explicit, context source, trust, schema, setting, column and required default must agree; the resolved binding uses the same provider-owned immutable live policy, never the caller-owned explicit object. Neither an absent provider policy nor a global default is inferred as required access. A provider configuration/implementation plan contains only frozen policy identity, never an ArkType callable, trusted value, Secret or JSON Schema body. An identity snapshot detached by serialization cannot supply the live authoring contract; binding it without the original constructor declaration fails closed. Packaged consumers must execute the declaration rather than treating deserialized configuration as runtime authority.

The live authoring factory keeps its genuine ArkType checks and a private-to-
package validator registry. The durable relational/query runtime imports the
portable validation and canonical snapshot module directly, not the ArkType
authoring module. This changes no admitted identity or SQL contract: genuine
callables are still checked against their registered parser and the portable
schema, while serialized managed closures validate their portable contract.
The split prevents a generated runtime with no ArkType authoring from bundling
the entire parser solely because it consumes admitted change-scope logic.

`packages/cli/src/application-local-postgres-contributor.ts` supplies the reviewed registration to the existing implementation-DAG contribution pass. It verifies exact implementation identity, configuration digest, resolved configuration values and credential-source provenance before calling the maintained native physical planner. Runtime bootstrap references are required. Bindings are captured before contribution callbacks. This pure step grants no runtime or lifecycle authority and starts no resources.

The focused integration entrypoints are `@archimancy/deployment-compiler/implementation-contributions` and `@archimancy/deployment-alchemy/local-postgres`. They exist for maintained deployment integration, not application authoring. They do not expose private lease or credential-resolution APIs. Preview dispositions identify these integration audiences; inventory regeneration accompanies the source handoff.

The native Alchemy operational method now checks the exact returned Docker
container ID, name, retained volume and declared loopback port after apply.
For a container on Docker's implicit default bridge whose attachment was lost
while Alchemy restarted that same retained resource, it reconnects only that
container to `bridge` and rechecks its identity and published port. A foreign
network, changed container, changed volume, non-loopback mapping or failed
repair fails the operation; no provider readiness or general adoption follows
from this narrow recovery. The private fresh path now lends the API-owned claim
to the native executor, whose canonical validator checks the exact activation
record before creating its provider record. Public execution must still derive
that executor input from the compiler, verify restricted SQL readiness and map
aliases to actual daemon identity:
two different Docker context names can address the same daemon, so the pure
plan's context-derived connection digest alone cannot prove distinct physical
scopes or authorize a retained migration.

The public local command now reads the compiler-emitted selected
`ApplicationImplementationPlanSet` for native PostgreSQL, joins each selected
graph provider's assembly binding to its canonical implementation ID,
configuration digest, profile digest, constructor version and literal context,
and rejects missing, duplicate or changed selection before local planning.
This is a provenance check, not an execution binding: the local supervisor
still reports `LOCAL_PROVIDER_UNRESOLVED` before provider creation.

The native Alchemy integration also offers a read-only Docker-authority
observation for a complete sibling set. It resolves each *explicit* context
to the daemon's actual ID, so two aliases to one socket collide on physical
container/volume/port claims. Fresh names, volumes and published ports must
be absent; a retained observation requires caller-supplied exact prior daemon,
container ID, names and port and rechecks the observed image, exact
data/credential/bootstrap mount set, and sole 5432 loopback binding in both
configured and observed ports. The just-returned Alchemy network guard also
rejects foreign configured/observed ports and mounts before its narrowly
scoped bridge repair; changed bind paths fail closed, not inferred equivalent.
The read-only observation executes no Docker mutation, cannot reserve a port,
cannot prove a previous state record trustworthy, and cannot itself authorize
Alchemy adoption or released-v0.7.1 migration. The private fresh coordinator now
holds the same claim across this observation and a fake-provider native execution
vertical, but it does not yet own compiler materialization, real private files,
SQL readiness, generic-supervisor effects or dependent runtime projection. A
stale read alone is not a fencing mechanism.

An internal `executeApplicationLocalPostgres` boundary now holds one
operational, epoch-backed deployment lease across the complete selected sibling
set. Its caller must supply the digest of the exact joined implementation plan,
explicit physical inputs and separately authorized native Alchemy apply and
restricted-SQL readiness operations. It checks actual daemon identity across
context aliases and all sibling physical claims before each effect, verifies
private credential/bootstrap files, persists an effect-pending frontier before
mutation, then requires the exact returned container ID and complete retained
Docker observation before recording readiness. A crash or failed/uncertain
apply or fresh readiness leaves `LOCAL_POSTGRES_EFFECT_OUTCOME_UNKNOWN`; re-entry
cannot automatically retry or adopt the resource. Exact retained replay
re-observes physical identity and reruns readiness without an apply. Changing
the selected plan or physical contribution requires an explicit migration, not
a fresh lease. The boundary does not derive credentials from ambient state or
grant public runtime access. Its concrete internal Alchemy callsite accepts
the exact versioned compiler requirements digest, selected contributor bytes
and private artifact directory authorities, rejecting omissions, altered
contributions and foreign paths before the lease or Docker read. It borrows
this one sibling lease for actual Alchemy Volume/Container resources and
operational state rather than acquiring a second independent method lease.
The exported internal callsite also requires the *same in-process immutable*
requirements object issued by the maintained compiler, rather than accepting
caller-created JSON and a caller-recomputed digest as issuer proof. It binds
the exact selected source plan and implementation metadata, native provider
and contributor contracts, canonical requirement IDs/phases, volume/container
node coverage and readiness-after-apply prerequisites; changed or cloned
objects fail before a lease/state/Docker read. Serialized artifacts require
fresh compilation from the selected plan and reviewed contributor, not
automatic authority on deserialization. This is still an internal trusted
selection boundary, not a public operational API or signed certificate.
The selected graph/profile preflight now supplies a separate in-process
binding-complete handoff: all native graph nodes, binding IDs, implementation
IDs and configuration digests must match the exact selected profile plan and
compiler artifact. The Alchemy effect callsite requires that unchanged handoff
identity in addition to compiler issuance. A compiler-issued zero-binding,
missing-sibling, foreign-binding or unselected implementation plan therefore
cannot reach a lease/state/Docker read; two selected aliases of one physical
implementation still form one physical sibling. This handoff checks source
selection shape, not runtime authority or a portable authentication proof.
The Docker service beneath these maintained providers checks that borrowed
epoch before and after *each* external call, including readback, create,
start, stop, delete and network effects; the bridge repair and each fresh
private file operation also check it. A lost post-effect epoch leaves the
durable effect-pending state unknown, not a success receipt. Neutral tests
exercise stale pre-effects and lost post-effects without starting a daemon.
Docker volume `create` itself is idempotent on an occupied name: the fresh
path now commits a random sibling claim nonce before effects, derives a
different internal label per implementation/volume, injects it under the
maintained Alchemy Volume provider and verifies it with an individually
fenced inspect after create, before any dependent container can start. A
competing writer that created the volume after read-only observation keeps
its foreign label and fails closed; no retained volume removal is permitted
by this fresh path. A process death or lost epoch after create stays unknown
and cannot silently retry or adopt the observed volume. Docker's exclusive
container-name creation and port-binding start are still contingent external
effects, not a global port reservation or a complete cross-writer ownership
protocol. This does not grant public
execution, recover an unknown outcome, or complete E0.

The public `archimancy dev` path remains fail closed with
`LOCAL_PROVIDER_UNRESOLVED`. It has not joined the operational boundary to
the selected contributor, private artifacts, Alchemy state, restricted SQL
and runtime endpoint/role projection. In particular, an empty operational
record cannot adopt released-v0.7.1 active state; the versioned deployment-state
migration must first transfer authority and preserve retained data. Focused
tests exercise the injected and real-provider-wired boundaries and adversarial Docker observations;
they do not prove a physical two-database journey.

The selected concrete profile may now lower into one complete internal
cohort directly from its compiler plan, literal/config environment references,
qualified image and exact physical name/port claims. The caller must already
own a canonical private 0700 artifact parent. This derives disjoint
per-implementation directories; two capability aliases share one physical
implementation, while omitted siblings, missing config, symlinked/exposed
artifact parents and colliding ports fail before effects. It reads no Secret
values and does not reserve a port or issue a Docker grant.
The selected graph and compiler plan must also match both administrator and
runtime Secret source bindings exactly for every selected sibling and alias,
including omission versus an environment reference and its complete typed
binding contract. A foreign or omitted Secret source is rejected during the
pure compiler/CLI selection preflight, before any private file, lease, state
or Docker effect. Matching references alone are not credential values or a
physical provider grant.

The internal Alchemy callsite derives administrator/runtime Secret *source
references* from the exact selected plan. Missing, malformed, duplicate or
equal environment credentials fail before lease/state/Docker; fresh files
materialize those references (or generated credentials only if omitted), with
fenced exclusive creation and no value in plan, contribution or receipt.
Retained files never regenerate or rotate. Caller-supplied apply/readiness
callbacks are rejected: Alchemy apply and fixed restricted-role SQL observation
are source-owned, with epoch checks around SQL. This remains an internal join,
not public CLI activation or application RLS proof. The original two-PG public
source lacks image and physical claims and still fails closed. A complete
authored declaration still needs operation-host/public-supervisor execution,
safe runtime Secret/endpoint projection, independent daemon/port proof and
released v0.7.1 retained-state transfer before physical E0 acceptance.

The selected implementation-plan join now proves the complete native
**binding** set, including two capability aliases backed by one physical
implementation. Omitting one selected alias fails closed; it cannot be used
to reduce the sibling set. An internal cohort-preparation step snapshots
explicit physical bindings before asynchronous I/O, requires precisely one
physical binding for each distinct selected implementation (no subset,
duplicate or foreign entry), lowers the exact canonical contributor DAG, and
returns both apply and readiness requirements with their digest. The separate
Docker observer still has to resolve aliases to actual daemon IDs and reject
cross-context physical collisions. The selected source now additionally binds
explicit `physical` Docker names and port before issuing this internal handoff;
it does not invent contexts, image digests, credentials or mutation authority.
The public CLI does not yet derive a complete private materialization/typed
endpoint and restricted SQL readiness from those declarations.

The internal selected read-only restricted-role observer now validates the
exact retained implementation-ID set and distinct canonical private artifact
directory/path set for every sibling **before any Docker observation or SQL/
credential read**. Its lower-level Docker check remains a non-atomic observation,
not a competing-writer claim. The public Alchemy `local-postgres` subpath no
longer exposes a generic callback receiving the raw credential URL. It exposes
only a fixed source-owned SQL role assertion returning a typed nonsecret role/
database observation; the credential is read and consumed inside that provider
implementation. The resulting CLI projection remains ephemeral and unconnected
to public startup, Secret issuance, application RLS or retained migration.

The concrete native operational method now checks its current lease around
Alchemy `deploy` and passes the lease check to its Docker bridge-repair helper.
The helper refuses an actual `network connect` without a live fence and checks
again after that command. This closes the real post-apply repair escape, but
Alchemy's underlying Docker Volume/Container provider executes several
external commands within one `runtime.run(deploy(...))`. Its per-command
effects still lack epoch checks. The private fresh-execution seam now calls the
sibling executor with the API authority's non-releasable borrowed claim, while
the older standalone internal entrypoint deliberately retains its own lease for
focused compatibility qualification. Neither path is connected to public
`archimancy dev`; no physical provider mutation is qualified until the underlying
effects share one fenced owner with compiler-issued materialization, crash-safe
Alchemy state and restricted SQL/runtime projection.

## Remaining source work

`ApplicationDatabaseRuntimeConnection` now distinguishes a provider reference (`connectionKind: "provider"`, exact `providerNodeId`) from the existing Kubernetes Secret shape. `ApplicationModelRuntimeConnection` preserves the legacy required cluster identity for Kubernetes model artifacts. Native/document model, query and stream declarations retain the provider reference. The graph validates agreement with the model's declared database; transaction/processor comparisons retain connection provenance. Kubernetes-only runtime and migration emitters require an admitted Kubernetes Secret projection and cannot manufacture one for a native provider.

The native execution boundary must resolve the referenced capability to its selected implementation, verify endpoint and restricted-role readiness, and inject that implementation's connection into the declared runtime environment. Provider references themselves grant no credential access. Sharing an implementation across capability aliases is represented by the resolved DAG; cross-alias transaction admission still requires proving a common physical authority. Kubernetes compiler emission is not the native host execution path.

The coordinating runtime owner approved this thread owning necessary model/authoring projection changes. Operational admission, retained state, effect observation, coordinator completion and canonical CLI command ownership remain with that owner.

## Evidence and next validation

On the isolated `codex/local-postgres-provider` worktree based on `2fa39578`, fifteen focused tests passed across constructor, contribution and native resource suites. The real authored canonical provider identity revealed a native planner validator restricted to fixture-style names; the validator now accepts canonical provider URIs while physical Docker names retain their original validation. The native plan records the original logical identity unchanged.

The initial whole-workspace TypeScript run exhausted Node's heap. The final focused TypeScript check and 66-package build passed. Eight final constructor/contribution/projection tests passed; broader selections passed thirty local-model/existing-profile tests, forty-one local/native-model/Drizzle/projection tests, and thirteen constructor/contribution/migration tests (these selections overlap). Changed TypeScript lint and typecast/module-boundary checks passed. The public inventory and preview dispositions include the new integration entrypoints. These checks cover source and pure planning, not native host execution. No runtime resource was started for this work. Existing PostgreSQL execution receipts cover older qualified source and do not qualify this constructor or its eventual model/CLI integration.

## Fixed capacity for sibling local JetStream and S3

The native API issuer derives a fixed backing only for an explicit literal
`storageSize: '1Gi'` on Darwin with the selected `orbstack` Docker context.
Its existing private artifact root is captured once, and closed backing fields
are included in selection, materialization and collision validation. Fresh
admission proves the image/root/mount absent before activation. This adds no
ambient binding or default and leaves authored unsupported sizes unchanged.

The backing graph precedes the existing named-volume/container/readiness graph:
retained or explicitly deleting image, ephemeral mount, actual named data volume,
provider container and authenticated readiness. Private outer directories remain 0700 and image/manifest files 0600. A provider
may grant read/traverse on its mounted data root (for example 0755), while exact
owner, inode, path and absence of group/other write remain required. Private image
custody uses exact file/directory identities, an intrinsic APFS VolumeUUID and a root-private signed
manifest. A serialized identity cannot grant filesystem capability. Mount checks
run before and after data activation and before stopped recovery; exact Docker
local bind options must agree with the selected mounted filesystem.

The nominal 1,073,741,824-byte image is a hard bound; metadata consumes part of
that space. It provides no storage reservation. The backend does not resize,
format or regenerate existing data. Root retirement detaches its exact owned
mount without forced foreign detachment. JetStream retains its image and named
volume; S3 `retention: 'delete'` destroys the exact owned backing and all its data.
Unknown or foreign custody remains preserved and refused. Cold adoption after
full teardown is a separate unsupported contract; a new API must use a fresh
allocation unless a separately reviewed retained-admission contract is supplied.

Physical backend feasibility is established by owned ENOSPC and UUID-retention
probes. Overflow through the API-owned named-volume path and NATS/SeaweedFS
behaviour at full capacity are not yet qualified. Neutral API service qualification, exact frozen package review and
original application journey qualification are tracked separately.


### Retained capacity and interrupted API recovery

A clean teardown retains JetStream's image and Docker named volume but detaches
its filesystem and removes the exact empty mount placeholder. The retained
volume's `Options.device` consequently points to an absent mount path until an
explicit retained startup recreates the owned mount. It is not usable storage
while detached. Do not create an ordinary directory at that path or attach the
image manually to make a fresh startup pass.

The provider now saves the non-secret image identity in the existing operational
lease store before exposing it to the mount resource. Alchemy's removal of a
retained resource row does not erase that separate custody record. A new provider
scope can re-prove the original signed manifest using the same persisted native
execution token. This is custody continuity, not application restart authority:
the API still refuses a stopped root or an unresolved pending frontier. No
receipt, present directory or `environment: 'retained'` option bypasses that
refusal. A missing image, replaced identity, wrong key, foreign attachment or
stale lease remains terminal. A deleted S3 image is not re-created from its old
custody receipt. The complete stopped-root API continuation remains unqualified.

If the API is killed or loses its lease while an image is attached, its old
scope cannot clean up with stale authority. The image may remain attached; a
new scope refuses it with `LOCAL_FIXED_BACKING_ATTACHED_IMAGE_NOT_ADOPTABLE`.
A failed detach also retires that provider scope: it must not retry through a
cached failed capability. Preserve the image, manifest, private credentials and
operational records. Lease expiration alone does not prove that old processes
or containers have stopped.

For operator diagnosis, capture the operation's exact application/name, selected
plan, last epoch and pending frontier, and the API/workload PIDs and process
groups already recorded for that operation. Inspect only the selected Docker
context, exact container names/IDs, data volume labels and bind options. Read-only
`hdiutil info -plist` and `diskutil info -plist <observed-volume-device>` can
establish the image path, owner UID, APFS UUID, root device and mount point.
Compare them with the private signed custody record and original physical
receipt; an arbitrary device name or expired lease is insufficient.

There is currently no supported automatic crash recovery, native reset or
operator detach command in this API. Do not force-detach, format, resize, delete
retained data, clear an unresolved operation record or regenerate credentials.
Recovery needs a source-owned current claim, proof that the prior owner and its
writers have retired, complete matching physical custody, and an explicit
retained-start/recovery frontier. Until that protocol is qualified, preserve the
failed allocation and use a separately authored fresh allocation for independent
work. This does not authorize deletion or mutation of the failed allocation.

Teardown joins provider and process retirement before releasing the claim. Each
fixed-backing command has a 60-second bound, with a one-second kill escalation;
two images may require multiple commands. The frozen two-image fixture measured
15.5 seconds. This is an observation, not an aggregate teardown time guarantee.


A fixed backing with authored deletion `delete` is single-use in its operation.
After successful destruction, the immutable original image identity remains;
output-less reconciliation selects retained proof and refuses missing data instead
of silently creating a new image. A private identity tombstone also refuses and
cannot convert this boundary into fresh permission. Use a separately admitted
fresh allocation for a later lifetime. Same-operation delete/re-provision and
crash recovery between image creation and identity persistence remain unsupported.
The actual Alchemy image-provider regression covers this refusal, stale lease
ownership and a removed Alchemy resource row; native backend and full API restart
qualification are separate.
