# RFP: Local native-provider supervisor operation

**Status:** CLI → API → runtime topology accepted by owner on 2026-09-20;
fresh-activation and retained-migration authority are explicitly separated;
the fresh observer/activation implementation and retained offline authority are
still required. No public execution is authorized by this document.

**Target:** One API-owned operation behind the `archimancy dev` client that can
eventually supervise selected native providers without creating a second
lifecycle authority

**Depends on:** [Profiles and Concrete Provider Bindings](rfp-v09-profiles-and-concrete-provider-bindings.md), [ApplicationPlan and Deployment-State Migration](rfp-v09-application-plan-and-deployment-state-migration.md), the local supervisor lease, and the native PostgreSQL selected-contributor boundary.

## Decision to make

`Database.postgres.local()` is selected by an application-owned profile and has an internal, fenced Alchemy executor. The generic local supervisor has its own persisted lease, recovery record, and prior-resource stop/reconcile behavior. Calling the executor from a generic resource hook, or lowering the native provider as the legacy `postgres` container, would therefore create two lifecycle/state authorities or substitute a provider. Both are prohibited.

The public local command must continue to return `LOCAL_PROVIDER_UNRESOLVED`
until the API-side operation authority owns the complete selected native
cohort. This is a deliberate safety outcome, not an external-provider fallback
and not a physical E0 qualification.

## Scope of the local Alchemy graph

The authority handoff covers **every Archimancy-owned local infrastructure
resource**, not only `Database.postgres.local()`. Each selected PostgreSQL,
Valkey, NATS JetStream, MinIO, ClickHouse, Ory Kratos, OpenTelemetry,
ClickStack or Hatchet container and retained volume; the `aws-local`
MiniStack host container; and each managed application host, worker or local
resource-authority process must be a native or focused Alchemy resource in
the selected `ApplicationPlan`. Its stable identity, dependency edges,
typed endpoint/Secret bindings and recovery state must be inspectable in the
same graph as the application. AWS resources *inside* MiniStack already use
Alchemy and retain their own concrete provider bindings. A supervisor may
execute a selected Alchemy resource's local effect only under the borrowed
API epoch; it must not keep a parallel Docker/process graph, lease or stop
record. An `externalProvider` projection or `alchemy: true` capability flag
over a supervisor-owned effect does not satisfy this requirement.

An external registry, external database or telemetry endpoint has a binding
but no Archimancy-owned lifecycle resource. Jobs, schedulers, actors and
workflow gateway operations use their selected runtime and backing state;
they do not acquire standalone infrastructure resources merely to appear in
the graph. The exact retained supervisor identities require the source
fence and target activation below before Alchemy can take over their effects.

Every apply to an Alchemy stack supplies that stack's complete current desired
program. A fresh, incrementally admitted sibling prefix must therefore retain
all earlier admitted members when adding the next one; a one-member program
is not a patch and can schedule the omitted siblings for deletion. This does
not authorize partial retained adoption or splitting one application into new
stack identities to conceal lifecycle drift. Volume creation claims remain
qualified by their declared execution context and exact physical name.

API execution uses its already selected configuration and provider mode.
Alchemy's CLI bootstrap must not reload ambient environment files or replace
that context inside the API apply path. Explicitly declared environment-file
configuration remains supported at admission; this rule prohibits an implicit
second source, not production use of `.env`. Prepared runtime effects capture
their configuration-provider identity, profile, state authority, adoption and
local/live mode before asynchronous execution. Deliberate value rotation inside
the selected live provider remains possible and subject to source reissuance.

An admitted execution method uses one private Alchemy runtime scope across its
awaited steps, not a freshly closed scope per step. The same selected service
context and artifact store survive until the enclosing method retires. Each
step still rechecks its existing lease and authorization; scoped retirement
completes before that method's lease release. A captured runner is revoked on
retirement. An unfinished started step must be joined and reported as a
contract failure, never silently treated as successful completion. Operation
and scope-retirement failures remain observable together, including falsy
causes; ordinary Effect error squashing must not discard retirement evidence.
Scope retirement belongs inside the admitted method attempt, before its
terminal receipt is committed. Failed retirement or a forgotten awaited step
therefore records unknown outcome rather than succeeded, and a later call
cannot redispatch it without the existing observation/recovery protocol. The
complete step, including its pre/post authority awaits, is registered before
the first await so retirement cannot miss an admission-delayed step.

This scope is neither a new lease nor a persisted resource graph. It does not
memoize independently rebuilt stack provider layers, establish an application
process registry, fence arbitrary provider finalizers, supply compiler-owned
argv/Secret projection, or implement restart/reload/reset. A long-lived API
controller must retain its execution scope, complete selected desired root and
provider registry through its own admitted lifecycle. Those integrations remain
required before public generic/native application activation; the finite method
helper alone cannot qualify them or authorize provider cleanup after lease loss.

The private application-stack runtime builds the selected curated provider layer
once in that enclosing scope, using Alchemy/Effect's existing scoped layer builder.
It retains only that layer's provider services, not a previously compiled stack's
service context or resource declarations. Every serialized apply compiles a new
complete desired program and delegates planning, output hydration and orphan
teardown to Alchemy. Its native local-provider registries survive unchanged applies
and updates; a new runtime builds a new registry and must observe persisted rows
through the provider rather than trust their stored readiness. Failed or uncertain
apply poisons the session until the owning recovery path, including when a callback
swallows the error. Currentness is checked before provider construction and each
apply phase. Concrete providers still own per-effect/finalizer fencing; this runtime
does not authorize arbitrary cleanup after lease loss. Compiler-owned process/argv/
Secret declarations, API controller integration and physical qualification remain
required. This internal runtime does not activate the public local path.

The internal managed-process resource uses that same Alchemy LocalProvider
registry. Compiler-issued workload contributions can join provider contributions
in one selected graph; the executable inventory reader belongs to the compiler
and is shared with the CLI and API-side assembly. It preserves exact generated
readiness probes, source digests and consumer membership instead of guessing
from an artifact role or an alive PID. The process provider keeps environment
values out of declaration/state, uses Alchemy's streaming Secret redactor and
awaits POSIX process-group retirement before another plan may reuse the registry.
The API application callsite now connects selected native SQL readiness, exact
workload environments, generated HTTP process declarations, complete-root update
and awaited teardown in this one provider scope. Active application readiness
retains its epoch and pending frontier; it is not the finite PostgreSQL receipt.
Stopped application state clears active process observations and cannot report
Ready. Recovery re-applies the same admitted Alchemy root for an owned process or
container restart, never adopting a changed physical identity. Source integration
is not live qualification: the opt-in local-Docker journey must prove startup,
a real generated route, updates, both restart cases and exact cleanup. Declared
migrations still require their owning executor; the application compiler refuses
before provider effects rather than bypass ordered/retained migration guards.
Other provider environments and host/operator workloads remain separate work.
The independent-supervisor provider-READY refusal remains; the native application
CLI path uses only application readiness from the API-owned lifetime.

The private controller's shutdown is awaitable. Retirement rejects newly submitted
work, joins already accepted admission/execution steps and their atomic claim
retirement, then closes storage. Closing must not invalidate the accepted claim
before its provider cleanup completes or replace an original provider error with
a storage-close error. This is a prerequisite for the live session, not proof
that the finite native executor already retains a running application root.

The source-owned native PostgreSQL executor now enters that one Alchemy provider
scope after its durable volume-claim token is admitted, before any sibling apply.
Every prefix retains earlier siblings; restricted SQL readiness runs inside the
same scope, and retirement completes before the borrowed claim returns. The
scope callback is internal, not a caller-configurable executor or public transport
input. The generated workload is compiled and inventoried by the API issuer;
the separate finite provider-only dispatch still rejects it with
`LOCAL_APPLICATION_LIFETIME_REQUIRED`. It must not publish application Ready until
the running root's SQL and HTTP readiness hold. The application callsite is now
connected in source; its physical journey and complete qualification remain open.

Selected provider-private PostgreSQL parameters use the same native connection
authority as ordinary model/query consumers. The compiler derives a private slot
identity from the selected implementation and alias, records it in workload
membership and hydrates the existing `runtime.postgres` API from an allowlisted
environment connection. It does not invent a Kubernetes Secret for a local
database; Kubernetes emission rejects native-only slots. Root and transitive
private constructors share this lowering, without a new application API.

## Accepted control-plane direction and location

The CLI is a user-machine client. It sends authenticated requests to the
appropriate Archimancy API and observes versioned results; it does not own the
persisted lease, effect frontier, provider credential, recovery decision, or
runtime effect. The API admits the selected application operation, persists
one authority record, and invokes Archimancy runtime/provider components as
needed. The CLI may start or connect to a development API for convenience,
but its process lifetime is not the operation authority and a restarted CLI
must recover the same admitted operation rather than mint another one.

The selected concrete provider binding determines where that API/runtime
must have provider access. A remote deployment uses a remote API and runtime:
CLI → remote API → remote provider components. If a selected
`Database.postgres.local()` provider really means Docker on the developer's
machine, the API/runtime for that *local provider* must run there or have an
explicitly qualified provider connection; the CLI initiates its request to
that endpoint. The remote API never needs to call back into the user's
machine. This does not create a new `--target`, installation, placement, or
substrate selector; profiles remain the sole optional assembly policy and
typed provider bindings own infrastructure, configuration and Secrets.

The current `archimancy dev` implementation directly invokes the local
supervisor. Migrating that call behind the API is source work, not a rename:
start/reload/reconcile/reset/status/session-grant must all address the same
API-side operation identity and auth/fence. Neither a CLI-held pid file nor
an API that forwards effectful work to an independently leased CLI supervisor
meets this direction. API authentication and compiler-issued selection must
not be replaced by caller-supplied plan/epoch/ready fields.

Until that shared lifecycle is wired, both public `--reset` and a generic
supervisor session's reset must refuse any native operation authority, private
artifact directory, or released-source snapshot in their state root. Presence,
symlink/nonregular custody, and uncertain filesystem observations are not
absence. This refusal occurs before reset hooks, provider teardown, or generic
resource removal; it does not read private artifact contents. Legacy reset may
remove only its known regular supervisor records, never recursively erase the
shared root. Unknown or concurrently created children remain intact. This is a
fail-closed compatibility boundary, not an API-native reset implementation or
proof of the complete operation lifecycle.

## Required operation contract

The accepted API-side operation authority must introduce one private
coordinator with this shape. It is a protocol boundary, not a new application
target, installation, placement, or provider selector.

```ts
interface LocalNativeOperation {
  readonly selection: ExactSelectedImplementationCohort;
  readonly epoch: PersistedOperationLease;
  readonly recovery: PersistedEffectPendingFrontier;
  readonly supervisor: GenericSupervisorResources;
  readonly native: SelectedNativeProviderResources;
}
```

Admission occurs at the API authority before any generic supervisor stop,
allocation, state write, Docker observation, credential-file creation, or
Alchemy operation. The API rederives and authenticates the exact selected
graph/profile/implementation-plan digest from its trusted compiler issuer;
the CLI request is not authority for a physical plan. Admission requires the
full distinct native sibling set (aliases map to the same implementation) and
explicit typed provider declarations. For native PostgreSQL those declarations
include a qualified image, explicit context, unique physical
container/volume/loopback-port claims, and administrator/runtime Secret
sources. The coordinator must reject missing, duplicated, substituted, or
cross-daemon-colliding claims; it must not choose names, ports, images,
contexts, or Secrets for the application.

The operation writes one epoch and effect-pending frontier before every external effect. Both generic process effects and native Docker/Alchemy/SQL effects borrow that same epoch and check it before and after each effect. A lost or uncertain post-effect result remains pending/unknown and cannot be retried, adopted, stopped, or reported ready by either half. The generic supervisor must not stop a prior resource until this admission and the native retained-state handoff are complete. Native Alchemy must not acquire an independent lease inside the operation.

The API claim serializes timer and explicitly borrowed renewals. At operation
completion or failure it stops scheduling new renewals, joins any in-flight
renewal, checks the terminal authority and only then releases its claim or
discloses success. A delayed renewal failure (including a falsy rejection) is
lost authority, not a successful result. Terminal failure retains every distinct
operation, renewal and retirement cause, including falsy rejected values. The
same rethrown cause is not duplicated; a single failure preserves its identity,
while multiple failures are exposed together without dropping the operation
failure. These rules do not make an
unawaited provider operation safe, prove process cleanup or authorize retry of
an unknown effect. Long-lived application process ownership remains a separate
implementation obligation under this same epoch.

The shared deployment lease runner must retain the same failure semantics on
legacy-owned, borrowed and operational paths: a rejected renewal is failure
even when its value is undefined/null/false, and distinct operation, renewal
and retirement causes remain available together. Timer renewals are serialized
and drained before disclosure/release. A borrowed path never releases the
owner's claim. This does not change a legacy lease's issuance/identity, lend a
new epoch, supervise explicitly started out-of-band renewals, or establish
provider cleanup/physical recovery.

The operational lease handle itself joins its currently pending explicit
renewal before releasing the SQL claim or closing storage. Concurrent heartbeat
calls share that renewal, and concurrent release calls share one terminal
retirement promise. Retirement refuses new renewals, currentness grants and
record writes. An asynchronous currentness observation must recheck retirement
when it completes; a read started before retirement cannot grant authority after
retirement begins. A failure while draining still attempts owner-only release and
retains renewal/release/store-close evidence together. This covers a pending
explicit renewal, not detached arbitrary SQL/provider work or a retrospective
record of every previously handled heartbeat. File lease issuance and the API's
separate borrowed projection remain unchanged.

After exact selected input admission, the coordinator performs these ordered phases:

1. Read-only observation of every declared Docker context, daemon identity, retained identity, and private artifact root; aliases are checked against the actual daemon, not context spelling.
2. A read-only, versioned `released-v0.7.1` mapping and lifecycle-handoff evaluation. An empty native record, a fresh environment, absent source receipt, ambiguity, or a changed physical identity blocks before mutation. The mapper may return only `blocked` or a proposed handoff; it cannot adopt or write active state.
3. If and only if a separately accepted handoff has fenced the source authority and compare-and-set activated the one operation epoch, materialize private `0700`/`0600` artifacts, record effect pending, run native Alchemy under the borrowed epoch, and re-observe returned identities.
4. Verify restricted runtime-role SQL readiness for each distinct selected implementation, then project only typed non-secret loopback endpoint and runtime-role references to declared application processes. No ambient `DATABASE_URL`, administrator credential, or Secret value is projected.
5. Record an exact versioned result that binds the application profile, selected-plan digest, operation epoch, physical observations, migration handoff, readiness, and runtime projection. Application-owned RLS policy readiness remains a separate original journey assertion.

No phase may infer deployed or browser support from local evidence. Provider, browser, HTTP, SQL, and adversarial campaigns supplement the application-owned `journey()` / versioned `JourneyResult` evidence required by the applicable product mode.

## Sibling and adversarial inventory

The implementation and its acceptance campaign must cover all public paths
that can start, reload, reconcile, reset, status-check, or issue a runtime/test
connection for a local application: CLI `archimancy dev`, API start/reload,
retained reconcile, reset/retain-only transition, status/identity, and any
public session grant. The campaign must aggregate at least these variants:

- two distinct selected PostgreSQL implementations, and two aliases of one implementation;
- same and different declared Docker contexts resolving to one daemon; duplicate port/name/volume claims;
- stale, lost-before-effect, and lost-after-effect epochs; crash with an effect-pending frontier;
- a prior generic resource record whose stop would otherwise precede native admission;
- missing/substituted profile, plan, image, physical declaration, Secret source, artifact root, returned Docker identity, restricted role, and runtime projection;
- exact released-v0.7.1 retained handoff, ambiguous/missing handoff, and a fresh environment (which is explicitly not migration proof).
- CLI retry/restart, authenticated API replay and changed request, API crash
  before/after effect, and a remote API that does not invoke any local callback.

Each unsupported mode is reported `blocked`, never synthesized from a local result.

## Release trigger

The CLI → API → runtime topology is decided. Effectful implementation may
begin only after the E0 authority owner accepts the concrete persisted record
schema and identifies the single API-side operation authority that can borrow
its epoch into both the generic supervisor and native Alchemy providers. The
accepted design must name the versioned v0.7.1 source codec/receipt and the
exact source-fence/target-activation compare-and-set. It then requires
source-owned neutral tests, independent review, maintained integration, exact
package consumption, and original application journeys before a physical E0
claim. Non-effectful API contract/migration source can be prepared without
calling it an active provider or migration proof.

## Historical record proposal and current API authority

The original CLI-only `archimancy.localNativeOperation/v1alpha1` proposal and record
codecs have been removed. They had no runtime callers, public exports or state
writers and were not retained-state compatibility codecs. Their source and
shape tests remain in Git history; they must not become another admission or
persistence authority.

The maintained implementation lives in the server's
`local-native-operation-api.ts`, `local-native-compiler-issuer.ts`,
`local-native-operation-authority.ts` and `local-native-atomic-operation-store.ts`.
It uses the distinct `archimancy.localNativeOperationAuthority/v1alpha1` record,
compiler-issued selection, existing atomic lease/CAS store and borrowed execution
capabilities. CLI requests ask the configured API to admit its operation; they
do not supply selected-plan, physical-provider, epoch or readiness authority.
Fresh activation, retained observation and retained migration remain distinct
contracts. This source implementation does not establish private retained
handoff, physical provider qualification or full local lifecycle convergence.

### Private configured-controller dispatch integration

The configured controller connects a private fresh-native operation to the
existing authority executeFresh and source-owned borrowed dispatcher. Its
host-owned source/state coordinates are captured before asynchronous setup;
no HTTP request supplies a plan, executor, lease or receipt. Setup failure
closes the newly opened atomic store. Pending/ready revisions retain the same
authority protocol, not a second record. HTTP exposes provider-effect-free
admission/status only; admission may persist its blocked record.

This private native-cohort source integration does not activate archimancy dev.
A fresh blocked code is not an execution grant; ready native state cannot
authorize the separately leased generic supervisor. The public command refuses
that handoff before runtime/provider reads or supervisor startup until the
complete application graph participates in one API-owned lifecycle. Retained
migration, generic-resource migration, physical effects and original application
qualification remain separate. Composition tests use disposable operation
storage and inert provider seams, not actual provider/private-effect authority.

The historical candidate record bound an operation ID, application/profile,
selected-plan,
requirements and cohort digests to the complete graph-node/binding/implementation
cohort. An alias could only repeat exactly the same configuration digest, physical
declaration digest and identifier-only Secret-source references. It also had one
host lease identity/epoch, a durable effect frontier, and a non-secret readiness
observation covering each distinct implementation. A `ready` record needed an
activated target handoff and no pending effect. It did not permit a caller
Boolean to promote readiness.

The historical migration arm was narrower than the operational arm. It was
either explicitly `blocked` (including `FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF`)
or recorded the exact v0.7.1 release commit/baseline/evidence/receipt and
physical-identity digests, followed by a source-fence receipt and a
target-activation receipt whose target epoch was exactly source epoch plus one.
A blocked migration record had no lease, frontier, or readiness. This validated
the proposed persistence shape only. The maintained API authority rederives
selected input from its in-process compiler issuer and validates its own
versioned persisted state; it does not deserialize the retired proposal format.

### Remaining persisted-authority decision

The accepted topology calls for one API-side `LocalNativeOperationAuthority`
backed by an atomic operational lease/store, with Alchemy's existing store a
candidate implementation rather than a CLI-owned authority. It must create
one operation lease and expose a small borrowed-epoch capability
(`assertCurrent`, record read/commit CAS, and epoch) to both the generic supervisor and the selected
native Alchemy executor. The native executor must be refactored to *borrow* that
capability instead of calling `withApplicationAlchemyOperationalLease`; the
API-side supervisor must run native admission and retained handoff before
`stopRecordedResources`, credential materialization, port allocation or state
writes. A separate operation record key must persist the pre-effect frontier
before every generic or native effect.

The rejected alternative is extending the current CLI-side
`LocalSupervisorLease` file.
It is an `O_EXCL` pid/UUID file with no epoch, record revision, atomic
cross-store compare-and-set or native Alchemy state interface. Giving it an
independent imitation of those properties would create a second lifecycle
authority. Likewise, routing through the current native executor unchanged is
unsafe because that executor acquires its own operational lease and state.

### Released-source boundary

The current `captureReleasedV071ApplicationDeployment` codec is not a local
native PostgreSQL codec: it only accepts released compiler-0.6.0 Kubernetes
deployment state and rejects non-Kubernetes source. The E0 API authority
therefore has
no released-v0.7.1 local-native source receipt, physical-identity mapper or
source-fence/target-activation CAS to invoke today. A fresh local state may be
recorded as a fresh operation if separately authorized, but it must remain
explicitly ineligible as retained-migration proof. Active retained-source
operation remains blocked until the owner supplies that codec and protocol.

### Persisted-authority decision: fresh activation is not retained migration

The operation authority has two deliberately different admission branches. They
must not share a Boolean `fresh` shortcut or reinterpret absence of a released
receipt as permission to adopt state.

1. **Fresh activation** is available only when the API host is configured for a
   fresh operation and its trusted compiler issuer has produced the complete
   selected cohort. Under the one API-owned operational claim, a provider-owned
   read-only observer must prove that every declared container, retained volume,
   host port, private artifact root, generic-supervisor record and native Alchemy
   record is absent. The observation is bound to the exact selection, physical
   plan, daemon identities and current operational epoch. Before the first
   external mutation the authority CASes an active operation record and a pending
   effect frontier under that same epoch. A name, volume, port, state or daemon
   collision fails closed; it is never adopted. This is creation of a new
   operation, not evidence about a v0.7.1 deployment.
2. **Retained migration** never uses the fresh branch. It requires the accepted
   offline/quiescent source and physical receipt described below, followed by
   source-fence and target-activation CAS. The existing portable
   `ApplicationDeploymentMigrationRun` state machine remains the coordinator for
   verify, prepare, fence, activate, observe, retire and recovery. The local-native
   provider supplies a source-specific implementation only after its external
   quiescent authority is independently qualified. No second migration state
   machine belongs in the local supervisor or native executor.

Both branches lend the resulting API-owned operational capability—epoch,
`assertCurrent`, record read/CAS and durable pending frontier—to generic and
native effects. Neither half acquires another lifecycle lease. The public local
command remains `LOCAL_PROVIDER_UNRESOLVED` until the fresh observer, activation
CAS and borrowed-capability wiring are implemented and qualified. Retained
deployments remain blocked independently; inability to retroactively fence a
released v0.7.1 writer does not authorize migration and does not prohibit source
preparation for a provably fresh operation.

The fresh acceptance campaign must prove collision rejection, competing API
claims, crash before and after the activation CAS, pending-effect recovery,
daemon-alias agreement and zero mutation before durable admission. The retained
campaign must start from the exact released artifact/state identity and exercise
inhibitor loss, changed observations, uncertain target dispatch and forward-only
recovery. Evidence from one branch cannot satisfy the other.

### C1780 API persisted-authority review candidate (non-effectful)

The private server `local-native-operation-authority` contract now retains a
versioned blocked admission with the compiler issuer's application, profile,
selected-plan, requirements and complete canonical alias/sibling declarations.
Each member records its qualified image, explicit Docker context, container,
volume, loopback port, private artifact root and exact identifier-only
administrator/runtime credential sources. Each source is either `generated`
(no reference/value) or `environment` (an identifier reference, never a
credential value); generated/generated, mixed and explicit pairs preserve the
selected constructor semantics. Same-implementation aliases must repeat the
exact configuration, physical and credential-source declaration. Distinct
implementations cannot reuse same-context container/volume names, any
loopback port across contexts, or a private artifact root. A trusted issuer is a necessary API implementation
dependency, **not** proof supplied by a structurally matching CLI callback.
The API must establish the issuer's provenance and rederive the entire
selection from its own compiler instance for every admission/replay.

The blocked admission is immutable under exact replay and rejects changed
selection, changed migration disposition, a stale/unknown frontier, and CAS
conflict. It neither borrows an active epoch nor exposes an effect API. This
candidate intentionally does not claim that a digest or context spelling
proves the observed Docker daemon: read-only observation of all sibling
contexts must reject cross-context daemon collisions before any effect.

For the owner decision, the proposed durable operational schema is one
`operation_lease` identity/owner/token/monotonic epoch/expiry row and one
versioned `operation_record` key/revision/selection/migration/frontier row in
the **same** atomic transactional store. The existing
`deployment-alchemy/atomic-lease-store.ts` has a viable fenced lease and
record-CAS primitive, but is not yet the local-native API authority: native
execution acquires it independently, generic supervision uses a separate
CLI `O_EXCL` pid lease, and neither accepts the one borrowed capability.
The accepted capability must expose `epoch`, `assertCurrent`, `readRecord`,
and `commitRecord(expectedRevision)` to both halves under the API owner's
claim. The operation record is keyed by the canonical operation identity,
not a caller-chosen record key or CLI process lifetime. Every generic and
native effect first commits `{id,kind,epoch,state:'pending'}` under that
claim, rechecks the epoch, dispatches once, and rechecks it afterward. A
crash/lost acknowledgment/lease loss leaves the pending result unknown;
neither half may retry, stop, adopt, or report it ready. Completion requires
an independently qualified observation/receipt CAS, never a caller ready bit.

The released-source transfer cannot be accepted yet. An exact native-local
v0.7.1 decoder must first identify its immutable released artifact and state
schema, release commit and evidence manifest, source authority/epoch, physical
daemon/container/volume/port identities, and versioned receipt; the existing
Kubernetes graph capture cannot stand in for this. The source owner must
also establish whether this mode had any released v0.7.1 source at all: the
exact released commit `3d482707d70e868c9e20267650c9ebfda573bc98` has no
`packages/cli/src/local-*` source entries and its deployment command uses
the Alchemy/TypeKro path. Absence of those paths is not a receipt proving no
retained state in a customer's environment. The source owner must
support a durable source-fence CAS (prevent new source work, drain/reject
in-flight work, then issue its fence receipt) against the same canonical
handoff identity. Only a target activation CAS from that fenced handoff
revision and epoch to `sourceEpoch + 1`, after live physical re-observation,
can lend the API operation epoch. Independent SQLite stores cannot make this
cross-source transfer atomic by convention. If the released source lacks a
fence protocol, an explicitly accepted offline/quiescent procedure is required;
this candidate does not invent a source receipt or automatically adopt a
fresh environment. The E0 owner must accept the exact source codec and
source-fence/activation transaction before effectful wiring begins.

### C1790 atomic blocked-admission source slice (not an issuer or effect grant)

`packages/server/src/local-native-atomic-operation-store.ts` now persists the
blocked API admission through the existing deployment-alchemy atomic lease and
record store. It uses the canonical application/operation operational identity
and the **same** `operational-leases-v1` SQLite store as the native operational
lease, not a new CLI pid-file lease. Admission acquires its fenced writer claim,
commits only a first blocked record with revision zero and an empty-deployment
precondition, then releases the claim; a prior operational record, live writer,
CAS loser or unresolved pending frontier cannot become a fresh admission.
The record contains no active epoch or effect authorization. A restarted API
reads exact persisted selection and migration and never advances an unchanged
blocked replay. The source has no API route and does not call the generic
supervisor or native executor.

The current `LocalNativeSelectionIssuer` remains a structural dependency, not
trusted compiler provenance. An API owner must move the complete authored
native-cohort preflight out of CLI ownership and recapture its graph, selected
profile/plan, requirements, sibling aliases, physical declarations and exact
credential-source references using the API's own trusted compiler generation.
The issued in-process capability must be non-serializable and invalidated by
source/profile/Secret-reference changes; request JSON and generated graph/plan
files do not authenticate themselves. Only then can this blocked admission be
used by an authenticated API endpoint. Exact released-v0.7.1 native-local
source applicability, codec/receipt and atomic source fence/target activation
still determine whether an active borrowed epoch can be created. If no
released native source can fence, an accepted offline/quiescent transfer is
required; absence of released paths is not fresh-state proof.

### C1791 API compiler-issuer continuation (blocked-only)

The API-host constructor in `packages/server/src/local-native-compiler-issuer.ts`
does not accept a caller-provided issuer callback, graph, plan, requirements or
physical binding. Its configured entrypoint/profile/operation identity and
non-secret environment belong to the API host. For each admission/replay it
asks the maintained compiler to discover the authored entrypoint inside an
API-owned worker thread, whose module/global cache is terminated after the
result. The compiler carries out both the original selected graph with its
unresolved source references and the resolved selected graph, exact selected
plan and SHA-256 of its complete generated discovery bundle (including imported
source). The worker message originates from that owned compiler invocation;
serialized graph bytes on a request remain unauthenticated and are never an
issuer input. A source edit, profile/branch, configuration value, Secret
reference, alias or physical declaration change recaptures different bytes
and cannot replay a previous blocked record. The pre-configuration graph is
joined to the plan by the maintained selected-execution issuer; the resolved
graph and provider contribution are independently checked against exact
physical and identifier-only Secret sources. The native contributor now lives
in deployment-alchemy source; the historical CLI path is only a re-export.
The issuer also retains selected external bindings, such as
`ContainerRegistry.local()`, in the complete graph, implementation plan and
readiness requirements. They contribute no locally owned physical resources.
Their graph nodes must resolve through the compiler's exact assembly binding;
changing an external selection revokes blocked replay just as changing a native
binding does. This does not claim the external installation is ready.

This remains a private source contract. The older generic
`createLocalNativeOperationAuthority(store, issuer)` is a structural validation
seam for neutral tests, **not** an API authentication constructor; only
`createApiLocalNativeOperationAuthority(store, configuredSource)` performs the
owned compiler recapture. In fresh mode that constructor now also owns the
read-only physical observer described below; neither constructor has a public
route or grants an effect. Compiler discovery and a content digest alone do not
prove Docker daemon/volume/port identity, released-source applicability, a source
fence or retained target activation. A callable borrowed epoch and all
generic/native sibling effect wiring remain forbidden until the applicable
branch has separately reviewed execution and recovery evidence.
An existing consumer observation is a concrete remaining physical
boundary: its selected managed database profile reaches the built server,
which exits before listening because `ARCHIMANCY_DATABASE_APPLICATION_URL` is
absent. C1791 does not materialize a provider or project a restricted runtime
role/typed endpoint/Secret to that server; the missing value cannot be
reclassified as an owner-supplied ambient host Secret. That journey requires
the subsequent single-authority provider lifecycle and original product proof.

### C1792 API-owned fresh physical observer (non-effectful)

Fresh API construction now supplies a real read-only observer rather than an
application callback. The API/compiler selection contains the exact absolute
generic-supervisor record paths that could own this operation; those paths are
validated, sorted, frozen and included in the selection digest. Changing or
omitting that inventory revokes replay. The observer derives every private
artifact root, Docker context, container, retained volume and loopback port from
the compiler-issued native cohort. It never accepts those identities from the
request.

Under the existing API-owned operational claim, the observer proves every
private artifact root and generic-supervisor record absent, checks every host
port through a read-only host inventory, and reuses deployment-alchemy's Docker
authority to resolve physical daemon IDs and prove declared containers, volumes
and published ports absent. Every probe is bracketed by `assertCurrent()`.
Missing tools, unreadable paths, invalid clocks, uncertain Docker inventory,
foreign resources and claim loss fail closed. Docker context aliases are retained
in the observation with their resolved daemon IDs; the authority then rejects
same-daemon container or volume collisions before activation.

The provider observer deliberately does **not** claim Alchemy-record evidence.
The atomic claim store proves that domain before and after observation, including
tombstoned records, and only the authority adds `alchemy-records` to the canonical
observation hashed into the activation record. The compiler-bound supervisor
paths are likewise retained in that canonical observation. The activation CAS
still writes an epoch-bound pending frontier; a crash after it remains unknown.
No artifact directory, port, Docker resource, credential, database or Alchemy
deployment is created or adopted by this slice, and `borrowedEpoch` continues to
deny effect authority. Retained v0.7.1 state remains ineligible for the fresh
branch.

### C1793 borrowed fresh execution source seam (private)

The atomic API store can now project its active operation claim as a provider
lease without release authority. The projection carries the same canonical
deployment identity, token and epoch and exposes only heartbeat, currentness,
record read/list and record CAS. Native PostgreSQL can borrow that lease instead
of acquiring another writer. Its existing standalone internal path remains for
earlier focused qualification; the API path requires the exact fresh authority
record to be the sole pre-existing record before the native execution record is
created. Provider CAS cannot write or tombstone the reserved API authority key;
only the authority-owned completion transition may replace pending revision 2
with ready revision 3.

The API authority and provider executor use one pure persisted-authority
validator. It binds operation, application, epoch, selected-plan digest,
complete distinct implementation cohort, observation digest/time and the exact
activation pending ID. Neither side recognizes authority from a string prefix
or a separately interpreted subset of the record. Before dispatch the authority
has already committed revision 2 and its pending frontier. A provider failure,
timeout, cancellation, receipt mismatch or lost claim leaves that frontier
unknown and replay is denied. A successful private dispatch must return an exact
non-secret receipt covering every selected implementation and a retained-identity
digest; only then may the same claim CAS revision 3 to `ready` and remove its
active epoch/pending fields. Replaying a completed operation returns that record
without redispatch.

Source qualification uses a fake Docker/provider vertical to prove the full
authority → borrowed lease → native PostgreSQL execution → exact receipt path,
including the provider's own pre-effect record validation. It creates no real
container, database, credential or retained host resource. No public route,
CLI activation, generic-supervisor effect, credential materialization, real
physical effect or product journey is enabled by this source seam. Retained v0.7.1
migration remains independently blocked by the offline authority described
below.

### C1794 compiler-issued execution materialization source seam (private)

The API compiler issuer now retains a private versioned execution materialization
beside its trusted selection result. It contains one entry per distinct selected
native PostgreSQL implementation—not one per capability alias—with the exact
configuration digest, resolved resource references and identifier-only
administrator/runtime credential sources already checked by the maintained
contributor. It contains no credential value. The persisted selection carries
only the canonical materialization digest, so source/configuration/physical
changes revoke replay without placing private execution inputs in the authority
record.

The private operation authority now lends that materialization only to
`executeFresh`, under the already accepted borrowed execution claim. Before
observation or activation it requires the digest-bound compiler result; it
checks the exact schema, plan and requirements digests, distinct implementation
set, selected physical identity, artifact layout and identifier-only credential
sources, snapshots caller-controlled records once, and returns a deeply frozen
plain capability. The compiler must reissue the identical materialization after
observation or the authority leaves revision 1 unresolved and refuses dispatch.
The fake provider vertical consumes these lent resources instead of rebuilding
them in the callback. Compiler and authority regressions prove cardinality,
exact binding, immutability, fail-closed absence/change behavior and rejection
of extra or digest-unbound input.

This still does not materialize credential files, invoke real
Alchemy/Docker/SQL effects, project a runtime endpoint or expose a public path.
Public and retained paths remain fenced.

### C1795 branded compiler-to-Alchemy dispatch seam (private)

The API compiler now retains the exact in-process plan, requirements artifact,
selected-binding authority, native contributions and artifact-directory
authorities needed by the maintained Alchemy executor. These branded objects
travel only beside the private `executeFresh` capability: they are neither
persisted nor serialized, and the HTTP projection still exposes none of them.
The deployment compiler's existing issuance predicates, the selected plan and
requirements digests, the complete native implementation set and exact artifact
directory layout are checked again before the source-owned dispatcher may call
the executor. Reconstructed or cloned requirements fail before lease, state or
Docker access.

The dispatcher supplies the compiler-issued materialization's resources and the
already borrowed API lease to `executeApplicationLocalPostgresWithAlchemy`; it
does not accept a caller plan, resource list, credential source, configuration
provider, lease or receipt. The executor now recognizes compiler-selected
external, no-contribution providers as outside this native operation while still
validating their complete readiness requirement in the branded compiler artifact.
It continues to execute and receipt only the selected native PostgreSQL sibling
set. The Alchemy runtime receives an explicit empty configuration provider, so
this seam cannot use arbitrary caller or ambient Alchemy configuration.

Focused source evidence proves the exact branded objects and borrowed resources
reach the maintained executor, a cloned requirements object is rejected, the
selected external registry no longer invalidates the native cohort, and the
real executor reaches its first read-only Docker observation. The observation is
deliberately failed before artifact or provider mutation. This boundary is not
yet invoked by the development HTTP route, performs no physical effect in its
qualification, and does not settle retained v0.7.1 migration, runtime endpoint
projection or the public application journey.

The API/compiler boundary snapshots the selected implementation plan through
canonical JSON and deeply freezes that plain value before issuing the selected-
binding authority. The exact immutable plan identity is the only plan lent to
the native executor; a reconstructed plan, accessor or post-issuance credential-
source substitution fails before credential, state or provider access. The
dispatcher also requires the active API-borrowed lease. It validates the
canonical deployment identity, epoch and persisted revision-2 activation through
the shared PostgreSQL fresh-authority validator, snapshots the lease identity
and methods once, and lends only that immutable wrapper. Missing, stale,
wrong-identity or non-pending authority cannot fall through to the executor's
separately qualified standalone-lease path.

As a separate non-effectful preparation, the compiler materialization now
retains the canonical model/query/stream/schedule connection slots already
derived by `applicationImplementationRuntimeConnections`. Each slot is bound to
the selected implementation and configuration digest, including its exact
environment name and alias path, and is checked against the private compiler
authority before dispatch. This is only the consumer-side projection plan: it
contains no endpoint or credential and does not start an application process.

The native PostgreSQL provider lifecycle now issues an ephemeral runtime-binding
capability only after the restricted role, database, login policy, schema policy
and SQL readiness checks succeed. Its loopback endpoint and role identity are
immutable public metadata; the credential-bearing connection value remains in a
non-enumerable closure. The dispatcher snapshots and validates that capability
against the selected physical port and joins it to the compiler's exact runtime
connection slots in memory. Neither the value nor the joined runtime environment
is included in the execution receipt, operation state, application plan or
Alchemy state. Mutating the provider-returned endpoint after dispatch cannot
redirect the joined binding.

This private source seam still does not hand the capability to an application
process. The local supervisor currently has only persisted/generated credential
bindings and caller host-environment bindings; treating this capability as either
would weaken the ownership contract. A dedicated ephemeral supervisor binding,
plus restart-safe read-only re-observation of an already-ready retained native
operation, remains the trusted-launcher boundary before public activation.

### Selected local Alchemy plan source slice (blocked-only)

An external `IndexStore.valkey({ provision: false, host, port })` likewise
retains external lifecycle. Local planning preserves the selected concrete
connection and declared host Secret for conventional and qualified generated
reader/writer environments. Each selected authority and logical alias receives
its qualified reader variables and password-source admission. Conventional
writer/rebuild variables use the declared projection authority; multiple writer
authorities fail closed rather than choosing a graph-order winner. It
contributes no managed container, volume or
endpoint allocation. A missing/portable host, invalid port, unavailable declared
password source or contradictory runtime projection diagnoses
`LOCAL_PROVIDER_UNRESOLVED`. This correction does not activate the API operation
or qualify owned local Alchemy resources, external availability or recovery.

Concrete `ObjectStorage.s3(...)` connections are data sources when their
ownership is external (including the constructor default). The local projection
must preserve the selected bucket, region, endpoint, prefix, path-style flag and
identifier-only credential sources; it must not replace that connection with
MinIO or generate a different credential authority. The existing shared
object-storage environment lowering and local declared host-Secret mapper are
reused for that projection. A missing required host source or contradictory
runtime projection diagnoses `LOCAL_PROVIDER_UNRESOLVED`. Explicitly disabled
providers impose no storage/credential readiness. Selected owned local-S3 or
ObjectBucketClaim storage without admitted Alchemy lowering likewise diagnoses
the missing binding instead of creating a supervisor-owned substitute. Raw
legacy local graph projections retain their historical migration scope only;
they do not qualify concrete-provider or local Alchemy execution. Task/rebuild
projections preserve optional endpoint/prefix omission. Inactive storage projects
its existing enabled authority without requiring connection or credentials;
local task workers use the same per-store enabled identifier as generated
Kubernetes workers. Generated task/rebuild S3 initialization occurs only after
that authority permits the operation, including artifact retirement.

The API compiler issuer now turns its compiler-issued physical contributions
into a canonical read-only `ApplicationPlan` with Alchemy lifecycle authority.
It refuses a managed node without an Alchemy resource type and exactly one
physical claim, and refuses Kubernetes composition fragments at this local
boundary. The blocked API selection records the resulting plan digest and
physical resource IDs alongside its selected implementation and requirement
digests. Two distinct native PostgreSQL implementations contribute two
retained Volume and two Container nodes; aliases share the same implementation
resources. The plan is rebuilt from trusted compiler discovery on replay, so a
changed source or physical declaration cannot reuse the previous admission.
The blocked API authority also checks that the recorded physical resource IDs
are exactly the Volume/Container pair for each distinct native implementation.
Missing or unexplained IDs fail before the admission CAS; a later complete
local graph must extend this authority inventory explicitly.

This slice does not yet contribute the generic local containers, volumes,
MiniStack host or managed processes, nor does it route public startup through
Alchemy. The legacy supervisor plan still owns those effects and projects
`alchemy: false`. A complete selected local `ApplicationPlan`, one API epoch,
and the released-source handoff remain required before effects or E0
qualification. The current native-cohort plan must not be used as a claim that
the full application graph has converged.

### Released-v0.7.1 applicability and offline handoff decision (blocked)

The exact released tag `v0.7.1` resolves to commit
`3d482707d70e868c9e20267650c9ebfda573bc98` and tree
`6bb855e183e71293c2d60881ebd2714411b4c5f6`. Its CLI package is
version `0.7.1`; the deploy/delete entrypoint uses the generated
`archimancy.deploymentGraph/v1alpha1` TypeKro/Kubernetes graph and Alchemy
installation state under `.archimancy/state/alchemy` with its own stack lease.
That release has no native-local CLI Docker/SQL execution module, canonical
native operation record, or source epoch check. The released Alchemy lease
heartbeats its own state but cannot check a newly introduced native handoff CAS
before every old mutation/deletion. A v0.9 API SQLite target store cannot
fence this released writer by writing a record into its different store.

`inspectReleasedV071NativeSource` now reads only an API-owned, sealed private
snapshot under a direct 0700 API parent, not mutable project pathnames. The
snapshot manifest names the exact released graph source path, including an
alternate `--out-dir`; it is **not** evidence that all output paths or active
writers were captured. The snapshot's graph, release-derived stack key,
version-2 identity registry and nonempty installation inventory must agree.
Foreign/empty stacks, incomplete or unsealed copies, symlinks and uncertain
identity are unqualified and the API issuer denies their admission rather
than persisting an ambiguous blocked record. A matched copy remains only a
Kubernetes/Alchemy **candidate**. A missing snapshot is not fresh or migration
proof. The candidate's graph bytes, manifest/source path, identity bytes and
nonsecret resource inventory metadata produce an assessment digest stored in
the blocked API record. Every replay rereads the copy and rejects even a
candidate-to-candidate artifact change under the same blocked code.

The private snapshot avoids the old ancestor pathname race with a live
released project: released writers can replace project directories without
redirecting any reader I/O. Its API parent is direct, owner-checked and 0700;
the sealed copy's directories are 0500 and its read files are 0400. These
mode checks are **not** isolation from a different process running under the
same UID, which could chmod or swap even a sealed tree. The offline collector
must establish API-exclusive staging/process isolation and capture the copy
before it can be used as a candidate; if that cannot be established, the
reader remains blocked and the source cannot advance. Resource bodies and
Secret values are not read.

#### Offline capture proposal and zero-writer protocol (non-authoritative)

`assessReleasedV071OfflineCapture` defines a bounded **proposal**, not an
issuer, collector, source fence or activation capability. It requires the
exact released commit/tree, version and an opaque digest of the installed
package, a selected graph path within the listed default/alternate output
roots, and an exhaustive *internally consistent* directory/file inventory
with opaque content digests. Every output root must include the graph,
composition and evidence directory. The fixed `.archimancy/state/alchemy`
root must include identity registry, leases and nonempty resource-state files;
temporary/backup files and any lease file must be enumerated, not silently
filtered. A missing lease file is a captured directory listing, **not** proof
that the old lease or writer cannot reappear. Unlisted absolute output roots
or source paths are unqualified until a collector can represent and walk
them; absence of the default root never means fresh state. The manifest has
only hashes and names, never credential bodies. Its package digest is a
claim until independently matched against the installed release artifact.

The exact released entrypoint inventory includes CLI build/plan/deploy; CLI
delete/destroy; status (which writes evidence), doctor/operator (which can
operate on application authority); explain (which may rebuild), replay
inspect and start/update-check (which must still be denied as entrypoint
siblings); the separate top-level `archimancy test` command, which forwards
caller-selected arguments to `bunx vitest run` through a Node child; the
CLI-to-Node handoff child plus Node build and deploy/delete/status
runners; Alchemy's `withDeploymentLease` heartbeat and lease retire/release;
Alchemy state `set`, `delete`, `setOutput`, `deleteStack` and identity-registry
claim; direct `@archimancy/deployment-alchemy` imports; direct CLI-library
imports; service-manager, CI-runner and shell-launched copies; and alternate
installed copies. The private
`releasedV071ExternalAuthorityRequirements` source contract makes that list
executable as an **incomplete-scope rejection only**. It always remains
`EXTERNAL_OS_AUTHORITY_REQUIRED`: a structurally complete proposal is not a
receipt and cannot assert an OS fence. `--out-dir` can be configured or passed
per command, so discovery must enumerate **all** used roots, not only the selected graph root. The released lease defaults to a
60-second TTL and heartbeats at one third of that, with `owner`, `token`,
`expiresAt`, and an expired-lease rename; lease expiry or disappearance is
not a drain/fence. A child process or direct invoker can outlive the parent.
Status/plan may be read-like Kubernetes operations but still update local
evidence/graph/Alchemy state. The old command-to-Node handoff may launch
another executable, and the direct API bypasses the CLI; stopping one PID
or locking one stack is insufficient.

The offline operator must first prevent **new** invocations for every listed
family (including service managers, shell/CI and direct library callers),
then terminate/observe all old parents and children, wait for in-flight
Alchemy/TypeKro/Kubernetes mutations and heartbeat/state writes to finish,
and keep the inhibitor held through two independent source observations,
capture, physical observation and any later target activation. The
collector must authenticate the installed artifact and independently walk
all source roots, graph/evidence, identity, lease, state (including backup
and temporary files) into a private, process-isolated copy; attest complete
paths, bytes and root ownership against symlink/same-UID swaps. The pure
proposal checker can reject malformed, incomplete or self-reported undrained
inputs but **always returns blocked**, even when every `stopped`, `drained`
and `restartPrevented` claim is true. Caller JSON cannot attest OS/process
isolation, a complete live walk, source immobility or physical identity.

Failure/recovery is deliberately asymmetric. Before a separately accepted
source/physical receipt and target activation, the released source remains
owner; discard a failed capture, retain/re-establish old writer admission
only after verifying no target effect, and restart from fresh discovery.
If a writer restarts, a graph/state/lease/output changes, a child or direct
invoker is unknown, the inhibitor is lost, or capture/physical observations
disagree, invalidate the proposal and return to the zero-writer step; do
not reuse its digest. After any uncertain target dispatch or activation,
do **not** reflexively release the old writer: preserve both sides blocked
and independently resolve pending effects/physical identity before a
forward or rollback decision. No current source implements an accepted
restart inhibitor, immutable collector receipt or cross-store activation;
those are explicit next owner/reviewer boundaries, not host-user secrets.

`inspectReleasedV071OfflineSurvey` adds a source-owned read-only byte survey
over an externally staged, private snapshot. Its fixed layout is
`package.bin`, `state/`, and `outputs/<index>/`, with exact absolute source
package/state/output paths bound into the observation digest. Thus an
alternate or external absolute `--out-dir` can be represented without
allowing a path in the snapshot manifest to redirect filesystem I/O. It
walks every staged child (including lease, temporary, backup and evidence
files), hashes opaque file bytes without returning Secret bodies, requires
the graph/composition/evidence and Alchemy identity/state/lease structure,
rejects static symlinks, hardlinks, special files, partial/unsealed copies,
unmapped top-level content and changed file/directory metadata. A bounded
file/byte/depth limit fails closed. The source now pins the exact public npm
registry ECDSA signature, public signing key and SHA-512 SRI for
`@archimancy/cli@0.7.1`; it verifies the registry-signed
`name@version:integrity` message and streams `package.bin` SHA-512 against
that fixed anchor. Caller-supplied expected digests no longer select the
anchor. The exact published metadata also advertises SLSA provenance for
the release-tag commit, but this source has **not** verified that Sigstore
bundle or authenticated all coordinated v0.7.1 dependency tarballs and the
actual installed directory. Matching the CLI tarball alone does not identify
which process/binary ran. A repository source review must independently
verify the pinned key/signature/integrity against npm's official registry
and release provenance before treating even the byte match as accepted.
Two equal observations are only
equal staged bytes, not proof of a zero-writer interval. Every survey and
comparison outcome remains blocked. The survey never opens live released
project paths, stops processes, copies state or grants an epoch.

The absent source seam is concrete: the released CLI and direct library
entrypoints have no cooperative fence; a Node API process cannot prevent
another same-UID process from executing another copy or mutating staged
pathnames, and its pathname-based walk is not an `openat`-anchored immutable
filesystem snapshot. The next implementation must select and independently
qualify an exclusive launcher/privileged process boundary or OS snapshot
that inventories **all** old invokers and source roots, prevents restart,
drains in-flight work, stages bytes with anchored ownership, pins an
authoritative installed-directory/dependency/OCI identity, and attests the two observations
plus Docker/SQL/Secret-source physical identity. A crash, inhibitor loss,
escaped child, unlisted absolute output, partial copy or changed observation
invalidates the handoff; before target activation source remains owner, and
after uncertain target dispatch both sides remain blocked pending recovery.
Do not transform this survey's `INDEPENDENT_INHIBITOR_REQUIRED` result into
activation by a structural callback or self-declared manifest.

No Archimancy-only wrapper around `packages/cli/src/bin.ts` or the v0.9 API
can supply that exclusion for **already released** v0.7.1: an existing
`dist/bin.js`, a Node handoff child, an older separately installed copy,
direct imports of `@archimancy/deployment-alchemy`, or CI/service managers
can invoke the old effects without entering the wrapper. Alchemy's lease is
per-stack and can retire after TTL; it is not a global source epoch. A
same-UID advisory pid file, `chmod`, environmental flag, port lock or target
SQLite row is bypassable and must never be accepted as a durable inhibitor.
The first executable owner action is to qualify an installation/process
binding that exclusively controls **all** old invocation identities (for
example a separately privileged launcher with OS-enforced execution and
filesystem isolation plus crash-persistent restart denial), or declare the
existing deployment unsupported for online migration and require an
operator-observed offline shutdown under an accepted quiescent authority.
Only that chosen boundary can safely implement exhaustive live-root capture
and issue the source/physical receipt described below; no generic CLI edit
to the maintained v0.9 line retroactively fences released binaries.

The source-versus-authority boundary is deliberately exact. Archimancy source
can pin the released CLI registry signature/SRI, enumerate the consequential
writer families, reject an incomplete staged survey, and require a future
receipt's fields. It cannot authenticate an installed directory or its
coordinated dependencies, verify a Sigstore/SLSA issuer and build linkage,
inspect every copied executable/process, prevent a same-UID restart, or prove
that an OS boundary held while a live root was captured. Those are external
authority observations. The companion pure contract requires either a
privileged OS execution/filesystem boundary or an accepted operator-observed
offline-quiescent authority to cover every inventory family, drain/preserve
unknown effects, hold inhibition through two observations/capture/activation,
and retain asymmetric crash/lost-inhibitor recovery. It issues no receipt,
epoch, provider action, process operation, filesystem mutation, or authority
acceptance.

A future durable handoff receipt must bind, in one canonical identity: the
reviewed released artifact bytes and provenance issuer; application,
connection, namespace, instance, profile and graph digest; every default,
alternate and absolute output root plus state/lease/identity/evidence byte
inventory; the two independently observed source snapshots; the inhibitor's
OS/process authority, creation/renewal/recovery identity and bounded
zero-writer interval covering parents, descendants and direct invokers; and
the physical observation's actual Docker daemon ID across aliases,
container ID/name, volume identity, reserved port, restricted SQL role and
identifier-only credential/Secret source. It must name the observer and
method separately from the asserting source, and carry an unresolved/unknown
frontier if any child, write, physical identity or target dispatch cannot
be accounted for. Receipt loss or process crash cannot release the inhibitor
by default. The target activation CAS must later compare that exact receipt
and source identity, and no target effect may precede a durable pending
record at the borrowed API epoch. No receipt issuer, trusted installed-byte
anchor, OS inhibitor or physical observer is accepted in this source slice.
No offline collector/completeness receipt, npm/OCI/evidence authentication,
dynamic released-writer drain, live Docker/SQL identity, source-fence receipt
or target activation is implemented. A changed live artifact after snapshot
does not change the copy; the separately reviewed zero-writer procedure must
verify the source again before any future activation.

Therefore the release-native source cannot be assumed to participate in an
online source-fence/target-activation CAS. The exact next authority decision
is an explicitly reviewed **offline/quiescent** transfer, not a target-only
synthetic fence: stop and prevent restart of all released CLI/deploy/delete,
Alchemy and other owners for the deployment; wait for their in-flight writes
to drain; capture the exact package/artifact/evidence and immutable legacy
state/lease identity; independently inventory every Docker daemon ID across
context aliases, container ID/name, retained volume, port, SQL role and
credential-source identifier; reject any unknown or colliding resource; and
record a bounded zero-writer interval with an accepted rollback/forward-
recovery operator procedure. Only an independently accepted durable handoff
and physical receipt may permit target activation at the next epoch. Until
then the API's blocked CAS grants no epoch and neither generic supervisor nor
native executor may dispatch effects. C1795 managed Database.postgres
materialization and its in-memory restricted runtime projection are implemented
as private source seams, but physical qualification, restart-safe capability
re-observation, trusted-launcher consumption and public activation remain
separate gates; the original two-PostgreSQL local/deployed/browser JourneyResults
remain unrun.


## 2026-10-10 amendment: native host operation and bootstrap contract

This amendment is the normative home of the Local operating mechanisms added
since the original native-cohort preflight. Historical blocked continuations
above describe their frozen evidence, not the current implementation frontier.
One API-owned claim still encloses one Alchemy root. No mechanism below selects
a provider, supplies a missing binding, grants credentials, authorizes adoption,
or creates a second supervisor resource graph.

### Renewal independence and owner progress

An API-owned keeper may renew the exact already-acquired claim from an owned
Worker using a second handle to the same operational store. It must not acquire,
release, transfer or replace that claim, write application records, or perform
provider effects. Timer and explicit heartbeat requests share a single in-flight
renewal. Failure is sticky: a later successful callback cannot restore currentness.
The API joins keeper renewal and exit before releasing the claim or closing its
store. TTL and epoch/CAS checks remain unchanged.

Parent progress is a separate liveness observation. The current interim keeper
can continue renewal during a main-loop stall within its finite progress window;
a valid lease therefore does not prove that the API event loop was responsive
within the TTL. Its current 1,200,000 ms default is **provisional**, not a generic
performance derivation or a consumer entitlement. Heavy emission, bundling and
callback analysis must move to owned off-loop compilation. After that change,
the progress bound must be requalified against neutral healthy-load and hung-owner
controls, rather than enlarged to accommodate each incident. Parent death or
keeper failure cannot authorize a successor to adopt a pending or retained root;
existing custody and restart refusals still apply.

### Startup admission and derived budgets

Child startup admission belongs inside the Alchemy process provider, after
upstream terminal-readiness dependencies resolve. A per-root semaphore covers
startup until readiness or startup failure; it does not own a separate child
lifetime. The queue timer stops when admission occurs. A host cannot consume a
permit while waiting for a declared receiver queued behind it.

The compiler-issued workload count determines the batch factor:
`max(1, ceil(workloadCount / maximumConcurrentStarts))`. Readiness and queue
budgets are saturating multiples of the declaration's startup budget, bounded
by the captured host maxima. Observations record declared/effective budgets,
count, factor and queue/admission timestamps. These are readiness-loop and queue
bounds, not a promise to bound every currentness, provider or retirement await.
The effective host snapshot and derived factors must also be recorded in the
operation receipt; that durable projection remains implementation work.

### Host operating policy

Host operating policy is operator-owned execution policy below assembly. It is
accepted only as data-only, own enumerable data properties at the privileged
constructor, copied/frozen before its first await or private state write. It is
not application graph, HTTP request, environment, profile selection or provider
configuration. A larger limit grants neither missing capability nor authority.
Policies must reject unknown fields, accessors and invalid bounds without invoking
getters. Consolidation must preserve each field's validator and invalid-input
ordering. Custody/lease/credential receipts are not host policies and retain their
specific identity, origin and exact-field checks.

The implementation currently has separate constructor/internal policy types.
The required successor is one documented `LocalNativeHostPolicy` aggregate,
compatibility adapters for existing options, and one effective receipt snapshot.
This aggregate is not yet implemented. Policy dimensions must remain distinct:

| Dimension | Current default | Status / rationale |
| --- | --- | --- |
| Concurrent child starts | `max(1, min(4, availableParallelism()))` | Conservative host reservation; performance qualification remains bounded to measured fixtures. |
| Startup / queue maxima | 120,000 / 300,000 ms | Provisional finite development-operation bounds, not throughput guarantees. |
| Parent progress window | 1,200,000 ms | Provisional compatibility allowance pending off-loop compilation and generic load qualification. |
| Retained output maximum / omitted request budget | 2 GiB / 700 MiB | Maximum is a historical compatibility default, not a consumer's requested capacity; compiler measures actual logical bytes. |
| Prepared callback table | 128 entries / 8 MiB UTF-8 | Provisional pure-cache retention bound; omitted entries use the maintained resolver; not a heap ceiling. |
| Generated JSON memo | 64 entries / 8 MiB UTF-8 | Provisional pure-cache retention bound; not a heap ceiling or authority. |
| PostgreSQL failure snapshot | 5,000 ms / 8 members | Provisional diagnostic bounds; never replace/extend the primary readiness error or grant SQL visibility. |

A default without an independent resource/performance derivation stays labelled
provisional. Hosts choose another supported bound from their own measured disk,
CPU, memory and operation needs. Resolved artifact budget remains in compilation
identity. Physical provider quotas and retained service data are separate.

### Required runtime inputs and bootstrap observations

Each emitter must declare the exact inputs consumed by its selected executable
in `ApplicationRuntimeArtifact`, extending the existing credential/endpoint/
connection metadata rather than creating a second slot registry. Declarations
identify kind, source and delivery. Every target either issues the exact input
from its selected binding/plan or refuses with a named diagnostic before child
start. Compiler conformance must cover all source families/targets, literal and
dynamic finalized names, and required integer/boolean helpers as well as
`requiredEnv`. Dormant compatibility helper branches require explicit accounting;
a textual scan is a check against declarations, not authority or an ambient-value
resolver. This machine-checked manifest is a required successor, not implemented
by the current prose audit. Remove target-specific control literals only once the
owning target projection and conformance gate are qualified.

The bounded passive startup phase/exception channel is a diagnostic observation,
not readiness or authority. It records spawn/output/listener observations,
classified health probes and selected SQL wait snapshots without inventing
unobserved timestamps or causes. Listener-bound is child-reported, not a port
proof. Launch correlation is not an adversarial security boundary. Declared-value
redaction and message pattern scrubbing are best-effort; private observation
fields must not be promoted into shared/public logs. This channel supplements
pre-export troubleshooting and converges into the observability RFP's Local OTLP
logs when the collector exists; it does not claim that collector is qualified.
The existing docs JSON field inventory is descriptive until replaced by types
and schema owned in code.

### Provider-internal fixed-capacity backing and legacy retirement

The current Darwin/OrbStack-only fixed-size image backing is an internal physical
implementation of owned JetStream and S3 capacity. It is **not PostgreSQL sizing**
and is not a new application substrate selector. Unsupported host/context/size
combinations refuse. Kubernetes/Ceph and PostgreSQL provider configuration remain
separate. Image custody, retain/delete policy and unavailable cold-root adoption
remain governed by their owning resource and operation proofs.

`local-supervisor-plan.ts` is frozen for removal: new native mechanics belong in
the API-owned compiled-workload path. The replacement is the existing
`ApplicationLocalRuntimeWorkloadContract` issued as `compilerExecution.workloads`
and the owning API operation receipt, not caller-authenticated plan JSON or a
second supervisor. CLI development/identity commands still consuming
`local-supervisor-plan.json` must migrate to the public native controller and
qualify the same lifecycle before the old artifact is removed. Stale literal-16
processor projections are scheduled for removal with required-slot conformance;
do not break older generated executables by deleting their inputs blindly.


## 2026-10-11 amendment: endpoint requirement phases

Compiler-owned runtime endpoint references declare `requiredAt: 'startup' | 'invocation'`. Omission means startup for compatibility. Both phases require an exact selected receiver, canonical environment key and explicit loopback endpoint projection in the same API-owned Root. The phase changes process ordering only; it grants no connection, credential, principal, effect or readiness authority. Unknown phases refuse before effects.

A startup endpoint contributes a hard receiver-ready edge. An invocation endpoint provides its exact location without making receiver readiness a prerequisite for registering its caller. Generated Local workflow actor-host references use invocation: the worker does not contact the host while registering with Hatchet or passing its own health/gateway checks. Actor dispatch still performs the existing authenticated HTTP operation and preserves its errors and admitted deadline/cancellation; authored retries may be zero; registration cannot fabricate actor success. Ordinary workflow query receiver references retain startup ordering. When usages share an endpoint, a startup use wins.

Workflow-gateway callers still wait for the owning worker and gateway, and the worker still waits for the retained admission authority and selected providers. The ordered executor continues to refuse genuine startup and mutual-caller cycles. Public application readiness still awaits all processes, including the host; making a location late-bound does not report the complete application ready early. Legacy Local lowering consumes the same explicit phase while retaining location projection. Kubernetes actor lowering is unchanged.

The phase survives public bundle serialization and the digest-checked artifact reader and participates in workload configuration identity. Old unphased artifacts preserve their old hard edge (and cycle refusal); regenerate the bundle to use the corrected actor-host descriptor. This amendment enables no stopped-root, cold or crash adoption.


### Invocation listener frontier

A Local workflow task contacts actor-host liveness first, with each GET and delay clipped to the already admitted execution deadline and abort signal. Liveness has no downstream receiver dependency and therefore cannot recreate the registration cycle. Once liveness succeeds, cancellation/deadline are rechecked and the authenticated actor POST occurs once. A lost POST response or a connection race after the probe is not retried by the transport; only authored task retry policy can repeat the task. A scheduled or recovered task uses the same frontier. This does not enable cold/stopped-root adoption or claim live recovered-task qualification.

### Startup and scope-retirement failure observations

The owning runtime captures its body outcome before outer scope closure. Bounded public error observations separate the primary and other operation failures from failures added during that scope retirement. Initialization without an observed body outcome remains unclassified. Parallel apply failures are operations; array position never grants a cleanup classification. Exact original errors, causes and falsy throws remain intact. Summaries use only provider-registered resource identity, closed phases/codes, numeric lifecycle observations and validated health-body categories, without arbitrary messages, stacks, URLs or child output. Frozen or non-object throws may have no attached projection. These observations grant no currentness, custody, readiness, retry or adoption.

POSIX retirement uses the exact recorded detached child group. A group-probe or signal-send EPERM remains unknown custody; it is not successful absence or permission to broaden targets. The observation records the source check and whether the launcher exit was observed. It does not prove group membership or operating-system ownership. A later ESRCH after joined child close is the existing absence proof; an unresolved denial still fails teardown.

Owned lease/claim/controller wrappers carry failure origin groups through reaggregation. Groups describe where a failure entered the enclosing boundary; source-registered phase describes what was observed and governs primary selection. A retirement-phase entry may remain in body-origin operations but cannot displace an available non-retirement primary. Scalar provenance inheritance is explicit at owned wrappers; fresh unrelated composition resets it. Failure lists and primary inspection are capped. The internal operation-failure seam composes observations only and exposes no registration, provider, credential or deployment authority.

### Failed full-root retirement sequence (2026-10-11)

A failed operation and physical retirement are separate outcomes. A source-issued joined teardown may be persisted as a distinct failed-operation observation only under the original current claim after complete apply and successful cleanup. It must preserve the operation error and unknown native/migration frontier; it is not Ready, completedStop or re-admission authority. Partial apply needs a complete created-process/close ledger and exact resource/network/backing custody before this route can qualify. Re-admission then requires an explicit released successor epoch, exact selected tuples and retained credential/data reproof. No prior root may manufacture custody from names, copied labels or lease expiry. This sequence is scheduled next; the first observation slice alone does not enable the route.

### Explicit query HTTP bindings (2026-10-11)

HTTP method does not establish mutation or read authority. Ordinary typed handler POST remains a mutation with its admitted idempotency key. An explicit `postQuery` alias must reference the genuine database-backed query/view from the same application lineage and preserve its canonical operation, selected identity, reads, authorization and budgets. It accepts the direct bounded JSON input and projects the existing snapshot value. GET retains its native-selection contract and snapshot envelope. No callback introspection, route name, missing effects or HTTP header absence may infer this read classification. Method/path/query ownership is compiled, conflicts with mutation/webhook ownership refuse, and canonical private routes continue requiring signed workload admission.

### Managed fresh physical domain (2026-10-11)

Logical implementation identity and physical API lifetime are distinct. Issuer-derived managed tuples bind the captured application, operation ID and validated explicit private artifact root before discovery. Those coordinates, not source digest, API owner, lease token/epoch, date or random value, scope names and derived ports. One-root update/reissue must remain stable. A new root is a new data lifetime; it is not adoption or cleanup of the old root. Moving, renaming or copying a private root also changes the domain and is not a supported retained restore. Explicit authored PostgreSQL physical tuples remain exact. Contributor/materialization/selection digests and dispatch must bind the resulting allocation, and every same-domain incumbent/file/port refusal remains.

### Same-lifetime recovery contract (2026-10-11)

While `startApplication()` owns its original open API root and claim, the native controller automatically observes that root. After each completed observation or recovery it waits up to 1000 ms (stop wakes it sooner), then serializes `checkReady()` behind source updates. This is not a fixed-rate timer or a one-second wall-clock recovery promise: dependency observations, event-loop work, updates and joined cleanup add time. No exponential backoff is implemented. Every detected recognized outage gets one complete admitted-root reconciliation attempt; successive successful recoveries have no explicit fault-count limit in the current implementation (repeat recovery across workload kinds is not yet qualified). An exception from reconciliation is terminal for that lifetime, not another retry loop.

The recognized set is the exact owning HTTP-readiness, restricted-SQL-readiness and owned PostgreSQL/JetStream/S3/Hatchet stopped-resource codes. Unknown failures, lost currentness and uncertain custody must fail the lifetime. By source inspection, the shared managed-process provider covers ApplicationHost and other admitted long-lived workload kinds (one neutral Node child is qualified): original child exit invalidates its Alchemy instance, and a successor waits for joined group retirement/close. Recovery re-applies the complete selected root, potentially recreating healthy process sessions too, preserving its operation epoch, selected identities and retained credentials/data. This is not a closed/stopped API root adoption route.

`status()` reads the currentness-checked committed lifecycle record; it is not a fresh HTTP probe. It can still report the last Ready before the monitor detects the outage. Before reconciliation effects, the authority commits `applicationState: updating`, clears process receipts, and projects `phase: blocked`, `code: LOCAL_APPLICATION_UPDATING`, with no endpoints. Only successful full-root readiness and its Ready CAS return the replacement endpoints. A terminal failure resolves `controller.failed` after owning teardown; subsequent status can refuse an unresolved persisted frontier. Observe that promise as well as status and service health. A single missing listener does not reveal which branch failed.

Replacement startup uses the existing source-count-derived host bounds: default concurrency at most four, active-start cap 120000 ms and queue cap 300000 ms (effective values depend on the admitted workload count/base timeout). Dependency/currentness/retirement awaits do not establish a whole-recovery deadline, so no universal 30- or 60-second completion guarantee exists. Consumers should capture before/after status, operation epoch/revision, owned PID/listener and classified `controller.failed` groups without manual respawn.

Qualification: a neutral real-child public-controller regression performs one SIGTERM under the same open root, observes blocked/updating with empty process receipts while an inert restricted-SQL recheck is held, then verifies a new healthy PID, unchanged epoch and joined stop. A separate real-child case preserves an unclassified dependency error, rejects stale Ready after lifetime retirement, retains data and grants no completedStop. Docker/SQL and compiler issuer branding are controlled seams; the authority, claim Worker, Alchemy, SQLite and child lifecycle are real. This does not prove original captured web/v6-migration recovery or data continuity.

### Schedule-management delivery and registered-reader conformance (2026-10-11)

A native schedule caller references the exact compiled schedule-control receiver by canonical runtime endpoint identity. Its management URL is the issued receiver origin plus the framework management path; a declared service-DNS value cannot substitute for this Local delivery. The existing internal-operation credential kind must be shared by caller and receiver. The receiver-ready edge is explicit, and the complete Root still awaits every workload. Other deployment adapters retain their existing management transport.

Required native environment metadata is a compiler-owned, names-only registered-reader contract with an explicit coverage label. The owning emitter registers a reader and emits that same named read after target/contract selection. JSON handoff validates bounded unique names/version and passes them through; this slice does not independently fold them into artifact/workload identity. Before issuing a native workload, every registered name must be provided by its selected environment delivery; private-file projection cannot satisfy an environment read. Failure names the workload and missing variable, without values. Actual-value hydration remains fenced and validates the exact declared environment before spawn.

This first registration covers schedule management. It does not establish complete coverage of all generated or imported code. Optional legacy branches such as installation-spec materialization must not be registered as unconditional native requirements; dynamic SDK reads and captured hosts need their owning declaration/source proof. A bundle substring scan, a Kubernetes env declaration or current-graph regeneration is insufficient evidence of those requirements. Full emitter/captured-host coverage remains an explicit architectural obligation.

### Active recovery observations

For an active claim in committed `updating`, public status may include `recoveryObservation`: monitor phase and monotonic elapsed milliseconds, reconciliation attempt, and nested runtime/backend observations. Nested backend phase is last-observed and may be stale when the outer layer advances; interpret it together with the outer phase. The observation is ephemeral and read only after current active authority is validated. It creates no probes or commits and changes no wait, retry, startup bound or Ready predicate. Source updates clear monitor observations so they cannot inherit an earlier recovery wait. Stored/cold, Ready and stopped roots omit it. Restricted SQL can be distinguished from recovery/application apply, but concurrent children within a single apply are not yet individually attributed.

Original development26 evidence correction: there were six total HTTP200 samples, only two with a matched replacement PID/listener; all six matched-listener samples were two200, one503 and three connection-unavailable. Replacement was observed, complete-root Ready was not. Native pending/failed custody is not cleared by these observations.

### Native parser host policy and admission diagnostics (2026-10-12 successor)

An in-process native host may explicitly supply `localRuntimePreflightHostPolicy`
with V8 old-space MiB and a per-member monotonic deadline including queue wait.
The policy is captured as immutable own data before asynchronous opening; it is
neither an HTTP field nor an application/profile/environment selection. Parser
success semantics are unchanged and the policy grants no execution authority.
Cold compiled output must retain final exact-byte/private-file revalidation;
a successful parser pass need not be repeated to attest those same cold bytes.
Cached generations must retain import-resolution validation against current paths.

Numeric admission observations may persist in a private diagnostic directory
under the owned artifact root. Atomic latest snapshots continue after bounded
history fills. Diagnostic I/O has an independent bounded budget and cannot
replace admission outcomes, establish readiness, release custody or become an
operation receipt. An abort may leave the last completed snapshot; asynchronous
phase-start persistence and sampled memory do not prove continuous allocation
attribution. Full compilation isolation and original performance acceptance remain
independent qualification obligations.

Admission diagnostic growth must be bounded independently of application
authority. Permanent exclusive slots may refuse further diagnostics at capacity
while admission continues; legacy entries/failure holes consume capacity. This
policy grants no deletion/reuse of old observation or deployment directories.

### Native compiler process authority handoff (2026-10-12 source successor)

Artifact emission may run in a source-owned compiler process to keep expensive
bundling off the API event loop. The API must retain source-selected execution,
private credential origins, workload lowering and owning lifecycle authority.
A private child reply is bounded metadata, never a cloned nominal proof. Before
issuing workloads the API must re-prove artifact and private-file bytes, complete
captured inventory and exact membership against its original selected bindings.
Imported source drift must refuse rather than reuse the original cache identity.
No failure may silently fall back to parent artifact emission or extend lease TTL.

Compiler-process heap/deadline policy is a privileged host constructor option,
captured immutably before root writes. Queue wait counts toward the deadline.
The owning child and helper group must be joined/proven absent before its slot
is released; uncertain retirement prevents further launches. Child and parent
memory observations must remain distinguishable. Per-build shared timings are
not exclusive per-workload allocation or CPU claims. Whole original admission
performance remains separately measured, never inferred from isolation alone.

Native compiler memory policy must distinguish V8 allowance, soft native GC
targets and sampled owned-group RSS budgets. A fixed supplier Worker may sample
only its own detached group/session, refuse before source evaluation if that
observation is unavailable, and stop that same group on observed over-budget
memory or a finite orphan deadline. Numeric refusal records confer no execution
or cleanup authority. Sampling latency and native memory outside V8 must remain
explicit; this is not an instantaneous OS cap. Native emitter preparation and
build calls must be bounded without changing returned artifact order or leaving
started work unjoined. Original invocation and sink durability measurements
remain required before claiming the admission performance target.

### Graph reproof diagnostic boundary

The original discovery graph digest is the compiler child currentness contract.
The API may additionally capture bounded class fingerprints at that same point,
before runtime connection/private configuration materialization. This metadata is
not an alternative proof: equality of class hashes cannot accept unequal graph
digests. Missing or unsupported diagnostic metadata preserves the existing refusal.

Private IPC binds each fingerprint manifest to the original graph digest and the
existing request binding. Rows contain only fixed member/path vocabularies and
internal hashes; refusal replies may contain only those two closed labels. IDs,
field names, locations, configuration, source and hashes are not public failure
payloads. The first differing class is selected in fixed member/path vocabulary
order; pure ordering is named only if every content class agrees. No class label
establishes authored source change, causal attribution, adoption or effect authority.

Graph identity includes emitted schema bytes. Generated recursive schema reference
names must not depend on unrelated library allocation history. The SDK owns stable
local reference naming while preserving reference topology and runtime validation.
Matched captured artifacts must be rebuilt when these bytes change. Offline graph
comparison is discovery-only, with explicit non-secret inputs; it invokes no
controller, workload emitter, provider effect or application startup. A regenerated
pair is not the historical failed pair and must be labelled accordingly.

### Delegated native JSON schema registry

A native JSON-column adapter may narrow runtime validation while delegating
structural emission to the original ArkType node. The adapter must retain both
the original emitter's actual node registry and the narrowed predicate registry.
It must not infer generated names by a string pattern, replace predicate
references, discard emitter options, or normalize application graph identity
without source authority. Generated reference renaming remains an SDK emission
operation; authored JSON Schema and runtime JSON validation remain unchanged.
Schemas nested under model operation metadata can be included in the closed
`model/structure` diagnostic bucket. That coarse bucket does not establish which
schema or model differs, or whether the original author changed any source.

Unused definitions that are proven by the actual ArkType registry and reference
only already-canonical local targets are retained and named by structural order.
This supersedes blanket preservation of their generated names in the earlier
recursive-schema note. Definition bodies, annotation literals and reference
targets remain; authored names and unknown definitions retain their names. Generated definitions
with unresolved local generated targets retain their names; ordinary reference
rewriting still preserves targets when another definition is renamed. This bounded extension also stabilizes original
root definitions retained inside native model operation schema envelopes.

### Fail-closed process reaping frontier

The bounded initial group-probe grace is separate from configured signal/exit
budgets and shared across pre-signal probes. It cannot grant cleanup from table
rows, PID presence or a close timestamp. Each attempt re-proves current claim
authority; unknown permission and currentness failures remain errors. Reporting
uses closed original-PID state/group and before/after-table probe fields. Real
zombie/reap primitive evidence does not establish the cause or resolution of an
original recovery failure whose process table reported no members.

### Recovery execution budget and close intent (source implementation, 2026-10-15)

This section supersedes the earlier code-only immediate-recovery and absent whole-attempt-budget descriptions. It grants no new activation, adoption or data-deletion authority.

The Local native controller captures `recoveryHostPolicy: { attemptTimeoutMs }` before private-root writes. This is privileged host policy, never application, environment or HTTP input. The operational default is thirty minutes; an owner can choose another positive integer within the platform timer range. This owner-selected ceiling is not a promised recovery duration or a lease extension. A forward wall-clock correction can conservatively expire a still-healthy attempt; this is an accepted fail-closed consequence of counting suspension time. It applies to an actual serialized passive-recovery attempt, not cold admission or explicit source update.

Each attempt re-proves the original epoch before execution and after awaited boundaries, and checks both monotonic elapsed time and wall elapsed time (including a suspension). A failed lease is latched by the existing native authority and cannot be revived by a still-live attempt or an automatic successor claim. A late timer cannot grant late execution. Close cancels the active attempt synchronously, outside the serialized update queue. Keeper loss and attempt cancellation reach cooperative SQL/readiness transports; their owning queries, pools and process finalizers remain joined.

Attempt expiry blocks new create/start/connect and provider execution, while stop/remove/disconnect and retained-backing detach retain the original lease plus exact custody checks. Created container IDs are captured before a late creation result is refused as success. A completed identical migration may continue; attempting to start migration SQL anew inside recovery refuses with `LOCAL_RUNTIME_MIGRATION_RECOVERY_REEXECUTION_UNSUPPORTED`. New/changed migrations still require the existing admission path.

The execution fence remains connected through post-apply readiness and delivery of the controller Ready CAS result. The post-CAS attempt check refuses a late serving result, but it is not transactionally coupled to that durable write: close or expiry racing the awaited CAS can leave a durable Ready row while the controller fails and joins teardown. That row is not a live serving/currentness or re-admission grant; the failed controller refuses status/endpoints, and a successor must use a supported fresh operation or qualified re-admission subject to existing retained custody. No automatic retry, epoch reacquisition or row repair is implied. `recoveryObservation.attempt` exposes closed state/reason plus elapsed/budget only. A retained cancelled observation does not assert that retirement is still pending or has completed; use the separate close observation and owning join.

This is a bounded execution-intent contract, not a universal settlement deadline. An already-started uncooperative Docker/host command or finalizer remains awaited; no `Promise.race` detaches it and no timeout manufactures an absence/disposal receipt. `closeWithin()` may return `close-incomplete`; callers must continue the same close join and retain custody. A cancelled/failed recovery can end with a rejected owning close even after cleanup joins, leaving its failed frontier quarantined rather than granting re-admission. Normal close with no active recovery is unchanged. A failed lifetime requires a supported fresh operation or qualified explicit re-admission; no automatic epoch reacquisition occurs.

Source qualification covers the actual controller/SQLite over inert providers, real native root/Alchemy/SQLite over inert Docker, completed migration continuation with inert SQL, and real SQLite expiry as the suspension seam. It does not qualify OS sleep/wake, live Docker cancellation, original recovery or native PostgreSQL rollback. Canonical build/pack and original intake remain required.


### M2 query producer qualification boundary (2026-10-15)

An opt-in query placement producer must pass the selected graph and the genuine
Local workload lowering to the existing output publisher. An artifact's
`reactive` role alone is insufficient. The producer retains execution and
database-consumer membership, the emitted readiness contract, required native
environment slots, framework credentials and runtime endpoint references before
lowering; the publisher then binds only a genuine re-lowered result. The
HTTP-only compatibility policy remains ineligible for query placement.

The neutral producer fixture uses an explicitly external event binding and
explicit deny-all gateway authentication. Its source tests use labelled neutral
module bytes over the actual authored graph and selected contributors. These
checks qualify preparation and provenance only. Real discovery/emission and
location-independent placement remain a separate heavy-window character gate;
unchanged sibling PIDs and changed query responses on an original require the
same-controller live update proof. Private-file or credential-bearing queries
continue on clean generation paths. No compiler speed, serving identity,
authorization or original-service success follows from this preparation gate.


The internal location screen may report its first closed syntax-refusal class in
the producer's bounded qualification receipt. This read-only observation contains
no source/import/path/value and cannot replace nominal lowering, private-input
checks, byte reproof, immutable pin or currentness. Screening and capture use the
same predicate; reporting a refusal never broadens the eligible family or turns
a clean-generation fallback into a launch proof.
