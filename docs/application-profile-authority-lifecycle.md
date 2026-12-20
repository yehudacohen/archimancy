# Application profile authority lifecycle

## Trust model

Application source is trusted to author the application, its Profiles and its
concrete typed provider bindings. Provider constructors and maintained
Archimancy authoring code run with that same authoring authority. An application
author can deliberately choose any supported provider and Secret reference;
profile provenance does not try to defend the author from their own source.

Lowered `ApplicationGraph` values are portable, caller-visible inputs. Code
that receives, copies, serializes or mutates a graph is not trusted to redefine
the authored Profile. Public compiler lowerers accept a graph as data, not as
proof of where its provider selections came from. Maintained builder,
discovery and compiler modules are trusted to preserve an authority grant while
creating projections.

This boundary is deliberate. Treating arbitrary code executing as the
application author as an attacker would be an impossible JavaScript capability
requirement: that code already owns `application.profile(...)` and can author a
different application. The protected boundary begins after trusted authoring
has produced the graph.

## Authoring authority

When `application.profile(...).provide(...)` records a provider, the
application builder captures a recursively frozen structured clone in a
module-private registry. The registry is keyed by the exact application state
object and provider node identity. It has one current generation per owner.
Each reconfiguration advances the generation, replaces the provider capture,
and makes grants from the prior generation stale.

The same private owner/state/generation registry also captures current assembly
implementation plans. The builder returns frozen owner-issued plan identities;
identical reads are idempotent. Live graph/composition projections retain the
same generation and an exact canonical graph snapshot. The validation-only
`validateApplicationImplementationProviderAuthority` facade requires an issued
plan and current graph/composition from that same owner, plus a unique matching
capability qualifier, provider node and binding ID. A shared implementation ID
alone cannot authorize a different provider binding. Changed catalog inputs,
builder reconfiguration and mutated portable graphs invalidate old handles;
restoring serialized bytes cannot recreate an identity grant.
Detecting mutation or unsupported canonical input on a current projection
revokes the shared owner generation, not only the queried subject. Every old
plan, graph/composition sibling and issued testing capability stays stale after
byte restoration. Trusted fresh builder reads can recover a new generation;
checking stale handles cannot revoke that fresh generation.

This authoring/testing admission is not physical compiler-discovery authority
or a replacement for selected execution contribution, deployment or retained
operation grants. Disposable PostgreSQL can consume it only through its existing
public test-provider boundary and still checks artifact, SQL, credentials,
expiry and revocation before allocation. Legacy profile-only validation remains
supported; a legacy branch is never silently reinterpreted as an assembly plan.

Generated graphs and maintained same-process projections receive a grant in a
module-private `WeakMap`. Validation requires exact WeakMap membership. Object
shape, properties, symbols, prototypes, resolver functions and public names are
never accepted as a grant. A target already granted by another owner cannot be
rebound, so two application owners with identical names and provider IDs remain
isolated. Registry values do not retain their owner or graph weak keys, and no
global map strongly retains owner lifetime.

The raw capture, owner-adoption and grant functions are private to the
Archimancy authoring package. They are absent from the Core, Archimancy and Compiler
package roots and from package export maps. Runtime workflow registration
validates against the exact application state owner before recording a
profile-backed engine.

## Compiler discovery and projections

Application discovery executes trusted application source, reads the graph
directly from its application composition, and immediately captures the
profile selections in a compiler-private weak registry before returning a
public projection. This second capture is needed because discovery bundles
application code into a separate module instance; private identities from that
bundle cannot authenticate objects in the compiler module.

The compiler registry retains one generation state for each exact discovered
source graph identity. Recapturing canonically equivalent provider
provenance is idempotent. Recapturing that same source identity after any
provider Profile, selector, branch ordering, configuration or Secret-reference
change advances its generation and replaces the frozen provider snapshot.
Every physical or derived graph granted by an earlier generation then fails
closed. Only the exact current source graph can grant the replacement
generation, including its selected variant, to a new maintained projection.

Workflow, managed-model, reactive, schedule and runtime-registration consumers
all validate the graph selection against their current private capture before
using profile-selected credentials. Compiler transformations inherit the
already admitted source graph's object-identity grant. They cannot create a
grant from graph fields, replace a grant on an object owned by another
application, or expose the capture through public exports.

Physical implementation-plan lowering retains the canonical `profile` contract
only on qualified `application-provider-selection` nodes. It continues to omit
legacy provider-local profile switches and flattened inactive configuration.
The compiler privately binds the selected plan variant to the exact physical
graph identity, then carries that grant through installation materialization,
host inference, public-surface, identity and runtime projections. Credential
validation on a physical graph compares concrete values with that one selected
canonical branch. Validation on an authored graph still requires its complete
profile selection to agree with every canonical branch.

Installation materialization treats those two uses separately. The portable
provider node retains the byte-for-byte canonical `profile` captured from the
application; `${schema.spec...}` references in inactive branches remain plan
provenance and are never evaluated or omitted. Beside that visible contract,
the current private grant retains an installation-materialized copy of only
the selected branch. WorkflowEngine consumers compare active configuration and
Secret identity with that private selected-branch view. Only a provider whose
visible profile exactly matches the current owner generation receives this
view. Forged, stale, cross-owner, serialized or otherwise changed profiles are
materialized as ordinary data and continue to fail authority validation.
Optional provider values must encode their authored defaults before profile
selection. The External WorkflowEngine token key uses the framework's typed
installation default, so a missing installation leaf becomes `token` in the
private execution branch while the visible canonical branch retains its guarded
schema expression.

Generated WorkflowEngine workloads project their Hatchet host, API, TLS,
worker-Secret name and token key from that authenticated canonical Profile.
Those Kubernetes values remain selected by `schema.spec.profile`, including
after the compiler has privately materialized one branch for validation. The
private concrete view proves the compile request is authorized; it does not
replace the portable TypeKro selection policy consumed by credential preflight
or worker startup.

## Serialization and reconstruction

JSON contains only the portable graph. It carries no authority context,
resolver, property, symbol, generation token or frozen root. A deserialized
graph therefore fails profile-backed validation by default.

Maintained same-process compiler plumbing may reconstruct a graph and inherit
authority from the still-current discovered source graph object. The source
object identity is the separately obtained capability; the JSON is checked
against its captured provider roots before use. A mismatched profile fails, an
already owned target cannot receive another owner's grant, and a stale source
cannot grant a new projection.

No public reconstruction or raw-context API is provided. In a fresh process,
callers must rerun trusted application discovery to establish a new capture.
Serialized graph data never authenticates its own provenance.
