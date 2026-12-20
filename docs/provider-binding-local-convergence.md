# Local provider-binding convergence

Status: active source implementation; no retained migration acceptance.
Authority: the accepted profiles/concrete-provider-bindings and deployment-state
migration RFPs. Profiles are the sole optional assembly-policy selector. Provider
configuration owns typed sources and Secrets; a deployment name owns state identity.
No new target, installation, placement or substrate selection layer is authorized.

## Current source findings

- Profile registration and immutable implementation plans exist. The CLI's
  profile deployment-family discovery currently recognizes AWS/Kubernetes, while
  local supervision remains a separate target/installation compatibility path.
- Local standalone HTTP host emission requires `managed-application-host`. The
  credential-free Starter profile now selects that concrete host directly;
  Kubernetes-backed developer, dedicated and external profiles retain their
  Kubernetes host. This does not establish complete local provider lifecycle or
  retained state adoption.
- AI backend endpoint/model fields previously accepted literals or compatibility
  schema references, but not public typed config bindings. This source slice shares
  the portable binding contracts in Core and accepts required string model and URL
  endpoint bindings without reading environment values during authoring. Existing
  Archimancy config/secret factories and exports keep their identity and behavior.
- AI constructors now register portable hidden declarations in Core. Archimancy
  normalizes them through its existing canonical configuration path and resolves
  them through its existing recursive profile resolver. Direct `AI.envoy(...)`
  and `AI.deterministic(...)` support `.identified(...)`; no application-package
  dependency or separate AI resolver is introduced. Constructor binding maturity
  remains experimental pending runtime and migration qualification.
- Runtime projection of the exact selected AI configuration and Secret authority,
  provider-native local physical planning, and canonical CLI execution remain open.
- The qualified released-state migration path targets exact v0.7.1 Alchemy/TypeKro
  source records. A retained local supervisor prerelease is a different source
  format and must not be relabeled as that baseline or silently adopted.

## Concrete selected-local managed EventLog endpoint

The compiler follows the selected EventLog implementation through its
canonical provider alias and lowers `nats-jetstream` to one retained owned
`provider:<canonical-id>` container, retained `<canonical-id>-data` volume,
declared client TCP/4222 port, stream, consumer and exact
`endpoint:<canonical-id>:client` binding. That endpoint now carries a typed
`managedPort` source (name, container port and protocol) **without** a URI or
the legacy `archimancy-local://` target placeholder. The local operation host
allocates its loopback port under the live provider lease and projects the
actual NATS endpoint only to declared consumers; no operation-host Secret or
ambient `127.0.0.1:4222` becomes compiler authority. Plan validation rejects
a value-bearing, foreign-owned, incorrectly named/ported, duplicate or
misidentified managed binding before startup. Direct external EventLog and
other provider configuration do not silently become owned local NATS.

An injected existing NATS installation uses the same provider binding with
`provision: false`. Its compatibility default remains entirely external. When
that binding explicitly selects `streamOwnership: "application"`, only the
declared Stream becomes an Alchemy lifecycle resource; the server remains an
external dependency. The selected-plan executor accepts an exact typed physical
connection binding for a lease-allocated endpoint, rejects a mismatched
implementation/configuration digest, binds declared Secret identity and keys at
the effect boundary, and never reconstructs the endpoint or credentials from
ambient environment. The compiler-issued graph/profile/requirements handoff is
checked again before Alchemy state or NATS effects. Retained state carries an
ownership marker and creation identity, so cold adoption and foreign same-name
replacement deletion fail closed.

The existing supervisor-owned local NATS installation remains a legacy
compatibility path and is explicitly not part of this convergence claim. It was
not extended by the injected-server correction. Moving that installation,
Stream, and consumer handoff into the one API-owned local Alchemy operation
remains an open versioned migration gate; both paths must not target the same
selected injected binding.

This corrects new selected-local **source** lowering while retaining canonical
provider, endpoint, volume and stream identities. It does not rewrite a
persisted v0.8 target-shaped artifact, adopt an already live prerelease local
provider, transfer its lifecycle writer, or prove retained data. The legacy
versioned compatibility decoder remains READ-only; an old sentinel/state
plan is migration input, not new write authority. A change of provider,
physical/endpoint identity, lifecycle owner or state authority must be mapped
to a versioned deployment migration class with exact source/target identity,
compatible evidence and fenced handoff; ambiguous state fails before
mutation. Native-local prerelease state is not the released v0.7.1
Alchemy/TypeKro migration baseline. Original owned broker/readback/teardown
and retained adoption remain independent qualification gates; source-aliased
tests or a fresh environment cannot establish those receipts.

## Typed Agentic Start local host

The opt-in `localProviders.objects` slot accepts the same typed
`ObjectStorage` binding as other profiles. If omitted, local keeps Starter's
owned S3 choice. If supplied, the selected local profile binds that exact
implementation to both object-storage tokens and Celld's state-store
dependency; Starter and Developer retain their own selections. An external
S3 binding contributes a connection and no owned storage lifecycle. This is
selected-plan coverage, not local Alchemy execution or retained adoption.

`agenticProfilesWith({ localProviders: { ... } })` accepts a concrete
`ApplicationHost.managed(...)` implementation in its `host` slot, alongside
the local PostgreSQL, JetStream and identity implementations. The host slot's
public type is the managed provider returned by that constructor, not the
resolved `ApplicationHostBinding`: assembly produces the latter only after
the named profile is selected. The cast-free checked-in local fixture inspects
all four provider identities and keeps Starter unchanged. This correction
does not select a target, invent a host placement or prove native provider
readiness, retained migration, or an original application journey.

The Start's primary database has one semantic binding shared by its profiles.
Its default PostgreSQL access remains `postgres.rls({ context:
AgenticPrincipalScope, column: 'principalScope', default: 'global' })`.
Applications intentionally requiring a concrete local provider's required
policy can supply `agenticProfilesWith({ databaseAccess: requiredPolicy,
localProviders: { database: Database.postgres.local({ access:
requiredPolicy }), ... } })`. The binding validates the exact schema, context,
setting, column and default against the provider; merely naming the same
context is insufficient. Matched explicit access is normalized to the
provider-owned immutable trusted-context handle. A foreign callable's prototype
or self-reported schema cannot substitute for the independently validated,
frozen supported portable contract; both input and parser output are checked,
and their canonical JSON v1 identity must match before a required RLS value
reaches SQL. The parser sees a snapshot and cannot mutate or substitute the
admitted scope. A `toJSON()` that changes its serialized identity is rejected;
the relational context freezes a canonical admitted snapshot so SQL, application
context and change-scope digests cannot drift after caller mutation. Genuine
ArkType predicates can narrow the structural contract, not widen it. Later
caller mutation cannot alter the published schema or access metadata.
`databaseAccess` applies to this one database across
profiles, not to a selected target or only one model. Every model must have
the required non-null column or an explicit global exemption where appropriate;
the application owns its admission and database migration. An existing global
database cannot be silently relabeled required or proven migrated by a fresh
runtime. No policy is inferred from a detached provider configuration snapshot.

## Workflow assembly and installation authority

The compiler records whether the selected application graph authority came from
an installation discriminator or from a target-free assembly profile. Workflow
credential validation uses the installation branch only for an installation
selection. For an assembly selection it instead requires the concrete
WorkflowEngine token key and worker Secret reference to match a trusted authored
profile branch, including provider, namespace, name and key identity where
declared. Consequently an assembly name such as `local` is not treated as an
installation discriminator, while a forged token/Secret pair still fails closed.
This is an authority distinction in generic compiler validation; it does not
create a local workflow provider, select a target or placement, mint a Secret,
or qualify a physical workflow, PostgreSQL, JetStream, restart, readback or
teardown journey. Transport observation and the later application journey retain
their separate causation and physical-provider gates.

## Configuration acceptance

The test uses `config.env.url` and `config.env` through a profile implementation,
collects only declared non-secret sources, and lowers two different values while
preserving the original plan. Missing required model or endpoint fails; secret,
optional, wrongly typed and malformed sources cannot occupy these identity fields.
Provider-owned URL protocol constraints survive canonical configuration and resolve
before physical planning. A backend intersects a caller’s stricter protocol
constraint; it never widens it. Plain HTTP remains an explicit backend policy. This is authoring/planning evidence,
not worker connectivity, inference, transport-policy or model-role qualification.

The initial `archimancy dev` composition build uses the selected profile and its
declared non-secret input values to resolve private runtime configuration. The
same Local resolver validates these inputs for native workload admission. An
explicit configuration proof takes precedence when a native caller supplies one.

## Remaining implementation sequence

The internal operational identity prototype derives a versioned state key from
application identity and an already resolved deployment name. Profile selection,
provider configuration and physical resource identities stay in plan/migration
records. Existing Alchemy operation-wide leases accept this key/digest pair while
preserving the legacy identity type for existing callers. The legacy identity
function and its persisted key derivation are unchanged. A separate versioned key
domain prevents accidental legacy adoption; it is not a migration implementation.
Canonical identity claims, plan persistence, provider-operation fencing and the
retained source codec must be integrated before this identity owns live resources.

Lease expiry regressions now reject renewal at or after expiry and reject malformed
or reversed persisted timestamps before takeover. A previous owner cannot renew or
release a successor's record. This is not atomic filesystem CAS: read/rename/remove
interleavings and provider-operation fencing remain distinct qualification work.

The internal atomic lease store reuses libSQL (already used by the development
journal) with local SQLite WAL and full synchronization. Acquisition is one
conditional SQL statement; renewal/release match identity, owner, token and epoch.
Renewal also requires unexpired authority. Release retains the epoch row so later
acquisition cannot reset the fence. Independent connections and separate processes
exercise contention, expiry takeover, stale claims and database reopening. This
storage primitive does not change active JSON leases or establish full backend
lifecycle qualification. Its epoch must reach provider-operation boundaries
before it can establish lifecycle fencing; a database CAS cannot cancel an already
admitted external effect. Original retained-state migration remains mandatory.

The internal operational lease adapter now composes that store with the existing
operation-wide heartbeat runner. It validates the canonical application/name
identity, returns the durable epoch, bounds contention with elapsed time, and
closes its database connection on release or failed acquisition. Borrowed operational
leases check current authority before invoking a callback and before returning its
result. Legacy JSON acquisition is unchanged. The runner loads the SQLite adapter
only when the operational path is called. This does not authorize legacy adoption
or replace provider-side epoch enforcement and effect reconciliation.

Operational leases now expose versioned-record read/commit operations. Each commit
checks lease identity, owner, token, epoch, expiry and expected record revision in
one SQLite statement; zero denotes an absent record. A stale worker cannot create
or replace a record after takeover. The existing credential guard is shared with
the Alchemy file-state adapter and applied before and after JSON serialization.
This is a persistence boundary, not validation of a canonical application plan or
adoption of Alchemy resource state. The canonical plan/identity schema and actual
Alchemy lifecycle still need to use the boundary. The separate-process store test
now exercises emitted ESM and requires `build:packages` first.

The internal operational Alchemy StateService now uses lease record commits for
resource/output writes and tombstone deletion. It preserves the pinned Alchemy
encoding/revival and persisted-resource validation, checks credential safety, and
scopes reads/writes to its deployment stack. Separate stages remain distinct;
cross-stack references require a separately authorized read boundary. Tombstones
retain record revisions so stale writers cannot recreate deleted records through
an old revision. Stage/stack cleanup is resumable per record rather than one atomic
multi-record delete. Native qualification can exercise this state adapter under
the shared operational runner; this does not migrate original file-state resources.

1. Complete inspectable provider constructor/configuration and runtime projection
   seams used by the local product. Keep private dependencies and credential scope
   explicit; reuse the existing resolver and physical provider/runtime boundaries.
2. Implement canonical physical orchestration from the resolved binding graph,
   including local implementations, without a competing global selector. Keep
   unsupported or mixed-provider effects explicit until qualified.
3. Record exact retained source artifacts, physical identities, lifecycle owners,
   outstanding effects, configuration provenance and data retention. Add an explicit
   recognized source codec and qualified offline/fenced transition as needed.
4. Use the existing migration run/CAS/receipt model for retained adoption. Prove
   one writer, interruptions, pre-commit rollback, post-commit recovery and preserved
   data/identities. A fresh runtime does not satisfy these checks.
5. Consume exact source artifacts in the original applications and requalify their
   actual journeys. Maintained-line source integration remains a separate obligation.

## Portable provider declarations

Core owns the structural implementation token, declaration options, hidden
WeakMap registration and identity proxy. Portable provider constructors use
`declareApplicationCapabilityImplementation`; application authors use the provider
constructors. The application provider-author seam retains eager canonical
configuration validation and delegates registration to the same registry. Profile
inspection normalizes portable declarations at assembly time without environment
reads. This is an in-process authoring registry, not deployment identity authority:
existing resolution derives stable identity, and copying a plain object does not
copy its registration. Runtime adapters/contributors are declared by reference,
not imported into Core or AI.

## Semantic capability references

Profile-only providers use the same semantic capability node IDs as authored
consumers. Core owns that shared ID constructor; application authoring retains
its existing export. Lowering preserves any existing authored provider ID and
uses the shared constructor only for a missing node. Qualified IDs include the
interface revision; missing revisions and collisions with unrelated semantic
nodes fail explicitly. This repairs generated agents whose inference reference
previously pointed at a different ID from a profile-only provider. It does not
authorize renaming deployed resources or bypass the retained migration contract.

The emitted-agent regression covers default and qualified AI bindings, typed
endpoint/model resolution, exact emitted route/backend selection without ambient
assembly variables, and omission of a managed-gateway URL for an external backend.
It executes the generated selection bootstrap; it is not an inference/network test.

The companion `ai-profile-entrypoint.vertical.test.ts` compiles a real source
fixture through isolated discovery and `compileTypeKroComposition`, selecting
only the named assembly profile and declared endpoint/model configuration. It
verifies the generated agent contract and absence of a managed-gateway URL.
No installation spec or execution-target selector is supplied. This closes the
full compiler-entrypoint gap for this AI binding; it does not establish live
provider connectivity, Secret delivery, canonical local effects or retained
migration.

## Native local resource composition (internal, not yet wired)

The pinned Alchemy beta.74 already supplies `Docker.Container`, `Docker.Volume`,
and explicit Docker contexts. Its container driver transports environment values
through the child environment, uses names in argv, and supports redacted inputs.
Reuse these resources instead of implementing a second Docker resource engine.
The internal deployment-alchemy local PostgreSQL composition requires explicit
physical identities, context, image digest, reserved loopback port and a private
credential-file reference. Its volume uses Alchemy retain policy; the replaceable
container uses destroy policy. No profile, target, installation discriminator,
or implicit context is part of that composition.

This is a low-level resource composition, not a public database constructor or
complete local deployment path. Native apply/restart and full state-secret
qualification remain required before wiring it into the canonical backend.
Retain policy preserves the physical volume but can remove Alchemy's state row;
it does not by itself prove recoverability or authorize adoption. Provider
bootstrap must still establish the restricted runtime role, migrations, connection
capacity, health and recovery before workload admission. Exact retained identity
migration and fenced execution remain mandatory. No original environment has
been adopted, replaced or restarted by this work.

### Credential-file and native lifecycle qualification

Resolved Redacted values cannot be persisted by the existing Archimancy Alchemy
state guard. Native Docker props therefore use the official PostgreSQL image’s
[`POSTGRES_PASSWORD_FILE` interface](https://github.com/docker-library/postgres/blob/master/docker-entrypoint.sh)
and a read-only single-file mount. Before any resource declaration, the execution
boundary requires an owned regular 0600 file in an owned 0700 directory; symlinks
and exposed files fail. The state guard remains unchanged and tested. Credential
materialization, rotation and lifecycle ownership remain required integration work.

The first real native fixture created the database, persisted a row, and reapplied
without changing container identity or data. Its initial restart probe used ordinary
Alchemy deploy, which compares saved declarations rather than refreshing stable
runtime state. The previous Docker diff diagnosis was incorrect. Alchemy already
supports forced native reconciliation (used by the existing AWS backend), and sync
for repair to the last deployed state. No Alchemy patch was needed.

The exact preserved fixture subsequently passed forced reconciliation with the same
container ID and retained row, credential absence from persisted state, native destroy
retaining its volume, and explicit test-volume disposal. This is fixture evidence;
original application migration and complete diagnostic privacy remain open.

Native PostgreSQL also preserves explicit `maxConnections` as server startup intent.
The portable deployment contract owns the same capacity validator used by the
compiler and native resource composition. Omitting the value preserves image defaults;
it is not inferred from or substituted for client pool sizes. Capacity changes alter
native container configuration while the data volume retains its lifecycle policy.
Canonical planning must explain that restart/replacement before mutation.

Native PostgreSQL qualification passes with the operational lease/state adapter:
initial apply, same-ID reapply, explicit connection capacity, restart with retained
row, credential absence from SQLite state files, native destroy with volume retained,
and explicit test-volume disposal. This is one fresh isolated native fixture; it
is not retained original application migration or complete provider-binding wiring.

### Restricted native PostgreSQL runtime bootstrap

The internal resource composition accepts separate private runtime-credential and
fixed initialization-script references. Both must pass the same owned file and
directory checks as the administrator credential. The script contents must match
the maintained source exactly; arbitrary initialization scripts are rejected.
The official image initializes `archimancy_runtime` with login and database/schema
creation access for runtime migrations, without superuser, RLS bypass, role/database
creation, replication or inherited privileges. SQL literal/identifier quoting uses
psql variables populated from the private runtime credential environment variable.
Passwords do not enter resource props, command arguments or persisted state.

Fresh databases set `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`. Setting only
the image's administrator password leaves initdb's loopback host trust rules in
place. Qualification reproduced an incorrect-password login, preserved that failed
fixture, then explicitly repaired its host authentication rules and proved runtime
writes, administrative denials, RLS and restart with the same container and rows.
The original failure receipt remains unchanged. That test-only repair is not an
automatic migration implementation and does not transfer object ownership.

A separate corrected fresh native fixture passes initial apply, restricted runtime
access/RLS, same-container reapply, restart with retained administrator/runtime rows,
credential absence from operational SQLite state, and native destroy retaining the
volume before explicit test disposal. The fixed script runs only during new-volume
initialization. Existing volumes require explicit observed migration; changing an
initialization setting or credential file does not rotate credentials or repair HBA
rules. Canonical provider construction, artifact materialization, readiness admission,
effect receipts and original application migration remain required.

The internal native artifact materializer now owns credential and fixed-script
creation, replacing fixture-only bootstrap creation. It returns file references,
never credential values. Fresh creation exclusively claims a directory under an
owned private parent; existing or partially created directories cannot be overwritten.
Retained admission validates every private file and the exact maintained script,
without creating or rewriting anything. Missing, exposed, symlinked or changed
artifacts fail admission. This does not claim an atomic multi-file transaction:
interrupted creation remains for explicit observed recovery under the operation
boundary. Tests cover competing creators and retained failure without regeneration.
The native lifecycle fixture consumes these source artifacts and passes restricted
access, reapply/restart, secret-free state, and retention/disposal qualification.

The maintained integration now binds these artifacts to canonical implementation
identity and an API-owned local-operation authority. The compiler projects one
runtime slot per admitted consumer while the controller supplies one verified,
process-local capability per canonical PostgreSQL implementation. Retained restart
replays compiler selection, validates the ready revision and exact sibling set,
brackets restricted SQL readiness with complete physical observations, and issues
no prepare/apply effect. This source path does not by itself qualify released
v0.7.1 migration, installed-package adoption, or the original product journey.

The internal runtime connection projection reads only the admitted runtime credential,
fixes the database and restricted account, and accepts a resolved local endpoint. It
returns Effect Redacted; it does not authorize a consumer or select a provider. Raw
passwords are URI-component encoded before assigning URL fields, including literal
percent signs. The shared state guard now detects live Redacted instances as well as
serialized envelopes, closing a reproduced output-persistence gap.

The maintained PostgreSQL runtime client successfully connects and commits a real
transaction through that projection. Runtime admission snapshots the artifact root
and endpoint once, verifies the restricted role, and keeps the credential-bearing
value outside persisted state. Complete physical/provider and installed-artifact
acceptance remain separate release gates; source readiness is not a claim that those
external qualification boundaries have passed.

The exact preserved fixture subsequently passed with packed Alchemy source
`29effacf22ed460b680efeec8ab0f9be2552e988` and Archimancy runtime cohort
`8b1283cffc0ce362f76b49c6c6f6f3137505076a`. Native reconciliation restored the
default bridge, retained the same container ID, and the maintained client read its
original committed row and RLS-filtered data over the published host port. Both
credential values remained absent from operational state. Native destroy retained
the test volume before explicit fixture disposal; the prior failed checkpoint was
preserved. This qualifies that exact isolated artifact combination, not a public
Alchemy release or adoption by original application deployments. Maintained
dependency integration and canonical per-implementation assembly remain open.

### Shared effect evidence before provider execution

The effect protocol implementation now belongs to portable Core. Operations retains
the same value/type exports and error identity; deployment-contract exposes that
same protocol to adapters without introducing an Operations runtime dependency.
The operational receipt store commits through the active lease epoch and explicit
expected revision. It reconstructs persisted history through the shared append
validator and checks that its logical identity matches the storage key. Attempts
share a logical chain; application/deployment isolation remains lease-owned.
Input receipts are copied to owned JSON before asynchronous work, and the shared
credential guard runs before and after that snapshot.

Tests cover unknown outcomes across lease reopening, terminal rewrite rejection,
competing revisions, expired epochs, foreign applications, credential exclusion and
misfiled logical chains. This is persistence only: no Docker call is executed or
retried by this adapter, and it does not claim dependency-side fencing.

After proven absence, the append validator can record a new admission under the
same logical identity only when given the matching retryable provider contract.
The attempt ID must be new across the chain and the admission count must remain
within `maximumAttempts`. Other transitions cannot change attempt ID. Unknown
outcomes still reject blind redispatch; the adapter never infers absence from a
timeout, invents a new logical identity or rewrites prior evidence.

Operational append/read accept the original contract resolved by the invocation
boundary from its admitted plan. Retry-containing history cannot be replayed without
that contract and is revalidated after lease reopening. Provider contract definition
snapshots and freezes policy metadata so later caller mutation cannot change an
asynchronous receipt decision. The adapter checks identity/revision and declared
policy; it does not itself prove that the caller resolved the authoritative plan.
Current authorization, qualified provider observation, actual dispatch/idempotency,
dependency fencing and retained migration remain required integration work.

The shared provider-authoring `defineCapabilityMethod` now attaches invocation,
observation and cancellation implementations to the validated effect contract.
Receipted, idempotent and retryable methods require an observer; proven cancellation
requires a cancellation method. Private provider clients are supplied at invocation.

An internal direct operational attempt runner validates input, checks current
authority before admission and again before dispatch, and commits through the
operational receipt store. A provider exception or invalid result records `unknown`
without retaining private diagnostics. A lost epoch or competing revision after
dispatch raises an unrecorded-outcome error and leaves the admission unresolved;
it cannot claim persisted success. Existing unresolved or terminal chains are not
dispatched again. Proven-absence retry still uses the original bounded contract.
Transactional intent is rejected here because it belongs to the owning transaction
dispatcher. Tests exercise real SQLite receipt persistence, not a live external
provider. Observer execution, provider qualification, canonical plan wiring and
maintained downstream adoption remain open; this runner alone does not supply
dependency-side fencing or qualify the original application journey.

The internal observer now resolves existing attempts using the same receipt writer.
Recovered admitted/accepted attempts first become unknown; no dispatch is inferred
from their prior state. Provider success/failure retains validated evidence, and
only an explicit validated absence observation enables the existing bounded retry
policy. Missing provider receipt IDs never become negative lookup results. Invalid,
private or unavailable observations leave the prior unresolved state intact.
Authority is checked before observation and again before disclosure/commit, and
epoch/revision fencing still governs all writes. Terminal and operator-disposition
history is preserved. This supplies the internal observation executor; canonical
plan integration and live provider qualification remain required.

### Selected local workflow binding authority

Target-free physical graph selection now retains an exact, source-owned assembly
binding record for WorkflowEngine providers: profile and implementation-plan
identity, binding identity, and the selected non-secret configuration digest. The
shared workflow credential boundary authenticates that record through the
current-generation private profile grant and recomputes the physical provider
configuration digest. It therefore admits a distinct application-authored local
credential while rejecting a token or Secret mutation that merely coincides with
an inactive installation branch. Workflow workers, Hatchet schedules, managed
model operators and reactive processors continue through this same fail-closed
boundary; compatibility installation profiles keep their branch selection rules.
## Target-free local workflow credentials

The optional `localProviders` assembly input owns every concrete provider that
replaces the Starter defaults in the target-free local profile, including the
WorkflowEngine. Applications must supply a typed local Hatchet implementation;
the Start binds that implementation to both the named and unqualified
WorkflowEngine tokens only in the `local` assembly profile. The local provider
must carry an authored application-owned credential branch with its exact
worker token key and Secret identity. Starter, developer, dedicated, and
external installation profiles remain unchanged when the optional local input
is absent. The compiler continues to reject missing, forged, duplicate, or
cross-namespace credential branches.

The selected assembly grant is retained when a graph is copied into workflow,
schedule, managed-model, or reactive descendants. Those consumers therefore
validate the same current-generation application binding rather than falling
back to an installation branch. A local scheduler may not provide an
independently conflicting WorkflowEngine key, Secret, namespace, or provider
identity; missing or foreign profile aliases fail closed before credentials are
projected. These source controls do not qualify a packaged or physical local
provider.
