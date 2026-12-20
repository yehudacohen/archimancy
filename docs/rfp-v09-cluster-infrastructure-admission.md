# v0.9 cluster infrastructure admission

Generated Kubernetes nodes carry explicit
`ApplicationDeploymentInfrastructureSemantics`. The typed `scope` and `class`
fields are the only infrastructure classifier; composition ids and resource
names have no admission meaning. Cluster infrastructure uses the portable
`ApplicationClusterInfrastructureClaim` in the deployment graph. The claim is
owned by the concrete provider binding and is evaluated before TypeKro or an
Alchemy lifecycle adapter can apply an effect. It covers controllers, CRDs,
CNI, ingress, storage, registry, identity, and database/operator installations
through one provider-neutral contract.

Each claim records its provider identity, provider-native identity, a digest of
non-secret compatibility inputs, intended effects, cleanup owner, and rollback
boundary. A clean installation has no incumbent and uses `adoption: none`.
The compatibility digest identifies retained infrastructure and state that may
be adopted. Ordinary desired changes such as a controller image, replica count,
or application runtime artifact stay in the deployment configuration digest and
do not turn a same-identity update into a retained-state migration. Changing a
state-store location or credential authority changes compatibility and remains
fenced until the provider admits an exact migration.
An existing installation requires exact compatible adoption or an explicit
retained-state migration record containing source and target identities and
compatibility digests. Missing, conflicting, or incomplete evidence produces a
blocked verdict and a deployment validation error before mutation. Explain
output carries the same redaction-safe evidence; credentials and Secret values
are never part of the claim.

The deployment compiler derives claims from the concrete node provider and
typed canonical compatibility data. Callers cannot supply observations,
adoption decisions, or migration records through the compiler. The operation
host constructs an authenticated Kubernetes `KubernetesObjectApi` read client
from the selected context. Provider discovery records exact absence or each
object's UID, resourceVersion, ownership, infrastructure identity,
compatibility digest, provider-binding digest, and a provider-keyed protected
content digest. That digest covers the complete live API object except `status`
and server bookkeeping (`metadata.resourceVersion`, `managedFields`, and
`creationTimestamp`); it includes desired spec/data, generation, UID, labels,
annotations, owner references, finalizers, and deletion state. The keyed digest
does not disclose Secret bodies or permit a low-entropy value to be guessed from
the receipt. Consequential coexistence is
inventoried cluster-wide across the workloads and cluster APIs relevant to every
typed infrastructure class; a differently named installation in another
namespace is still an incumbent. A short-lived signed receipt also binds the
graph claim, cluster identity, concrete provider binding, time, and nonce. The
binding fingerprint covers the API endpoint, CA, TLS server name, proxy and every
client-node credential form, including file-backed CA/certificate/key contents,
through redacted canonical digests. Secret values and live object bodies are
omitted.

"Consequential" is scoped by concrete provider identity and ownership. A
shared provider's differently named installation in the same provider family
remains an incumbent across namespaces; an unrelated controller, webhook, CRD,
or another application's independently owned fleet does not block it. Network
provider discovery also recognizes competing CNI implementations because they
share the cluster dataplane. The exact desired native resource identity is
always observed even when independent peers may coexist. List responses may
omit per-item API version and kind; the authenticated query supplies those
fields, while contradictory item fields fail closed.

Registry workload family discovery uses declared application labels and images
when present. Native HelmRelease names, release names and chart family remain
consequential even under unrelated application labels. A storage gateway may
include a registry installation name in its resource name without becoming a
registry incumbent. Workloads without application
labels retain the legacy name check; Harbor images remain consequential even under
unrelated labels. An unlabelled Namespace name alone does not establish an
installed registry. Desired native identities are still read and fenced exactly,
and a labelled Harbor namespace or differently named Harbor workload remains an
incumbent. This classification grants no adoption, migration or deletion authority.

Existing objects are reusable only when every observation exactly matches the
provider-owned identity, compatibility, ownership, and binding. Retained-state
migration additionally requires an explicit authority bound to that same
provider binding and exact source and target identities and compatibility
digests. Migration authority is issued and revoked by the authenticated provider:
the deterministic ConfigMap is created first, then an exact-resourceVersion
replace stores an issuer-signed envelope bound to its UID and provider binding.
Readback verifies that proof, and revocation uses UID/resourceVersion
preconditions, so caller-authored metadata and delete/recreate replay cannot grant
migration. Partial or drifting observations fail closed.

The selected TypeKro adapter stamps provider evidence metadata into both the
declaration and its digested direct execution record, obtains receipts, and refuses
missing or blocked discovery. A blocked result reports the desired provider
identity and compatibility/binding digests plus a bounded list of incumbent
resource identities, versions and observed migration metadata. This diagnostic contains
no credential values or resource bodies and grants no adoption authority.
The lower-level Alchemy backend verifies receipt authority and re-reads every
object inside its operation lease immediately
before plan, apply, or destroy. Before each individual direct Kubernetes write and
each TypeKro cleanup, it signs the exact expected presence transition. The next
read admits only that transition. An unrelated resource may have a new
`resourceVersion` only when its UID, protected-content digest, and all other
signed observation fields remain identical. A fresh read supplies the new
`resourceVersion` for any later target write; update and delete continue to use
exact UID/resourceVersion preconditions. A changed spec, generation, authority
metadata, ownership, finalizer, deletion state, or binding remains drift and
fails closed except for the narrow signed transitions below.

An authorized HelmRelease create may produce chart children before the next
receipt renewal. A newly observed child of a consequential infrastructure
class is admitted only when the signed transition names that exact HelmRelease,
its freshly read protected content and UID match the current desired
observation, its Ready condition and top-level observed generation match the
current generation, and its Flux inventory contains the child's exact
namespace/name/group/kind/version (an empty namespace occupies the first
inventory field for a cluster-scoped child). A fresh child read must match the listed
observation's UID and protected-content digest and carry Helm's managed-by
label plus release-name and release-namespace annotations for that exact
release. Every admitted child enters the next signed receipt and is compared
on subsequent renewals. A preexisting, unlisted, foreign-owned, missing or
changed child remains drift; inventory status alone grants no adoption or
effect authority. No child may be removed or replaced as an incidental
transition. This allowance is scoped to the signed HelmRelease effect, not
general controller churn. Chart CRDs without Helm ownership metadata remain
fenced even if Flux lists them in inventory.

A PVC controller may first add only the three named provisioner and
selected-node annotations while the claim remains unbound; the two `pv.kubernetes.io/`
completion markers require verified PV binding. This intermediate state retains the exact PVC
UID, spec apart from `volumeName`, protected metadata and prior annotation values.
No PV identity is inferred from those annotations. The first unbound-to-bound
transition is a separate admitted state transition, not status churn. The provider re-reads the named PV,
requires its claim reference to match the PVC UID, namespace and name and its
storage class to match the PVC, then signs the PV UID and name into the renewed
receipt. A second binding or replacement PV is drift. Only `spec.volumeName`
and monotonic addition of the exact Kubernetes binding-controller annotation keys
(`pv.kubernetes.io/bind-completed`, `pv.kubernetes.io/bound-by-controller`,
`volume.beta.kubernetes.io/storage-provisioner`,
`volume.kubernetes.io/selected-node`, and
`volume.kubernetes.io/storage-provisioner`) may differ during binding completion;
existing annotation values cannot change or disappear. The two `pv.kubernetes.io/`
markers must equal `yes`; the other added values must be nonempty. Every other
field remains under the protected digest. This permits a successful multi-resource apply or delete
to pass through its expected intermediate state without weakening drift fencing.
After the host authorizes one exact PVC present-to-absent delete, Kubernetes may
report that same UID as Terminating while a workload still uses the claim. The
signed receipt may carry this prior deletion as observation continuity, never as
authority for another effect. Renewal admits only a present PVC with Kubernetes
deletion metadata, the same UID, unchanged provider identity, spec and protected
content apart from that deletion metadata, and the removal of only
`kubernetes.io/pvc-protection` from the previously signed finalizer set. It also
admits final absence. An added or different removed finalizer, changed content,
missing deletion metadata, replacement UID or altered binding remains drift.
The host consumes the prior nonce and separately obtains fresh authority for a
dependent Deployment delete; it cannot hold the shared effect permit through
PVC 404 when that Deployment must release the volume. The pending observation
is cleared only after absence is re-read. This exception does not authorize a
second PVC effect or suppress unrelated resource comparison.
When drift is fenced, the diagnostic names the signed resource transition and
classifies changed binding annotation names as added, modified, or removed;
it does not print annotation values or resource bodies.
An unchanged signed observation of an authorized partial installation remains
admitted while the next individual resource receives fresh authority.
When an operation lasts beyond a receipt's short TTL, the API host may renew
the prior signed observation only while it still holds the same operation lease.
Renewal consumes the prior nonce, revalidates the selected cluster and provider
binding, re-reads every resource, and accepts only an unchanged observation or
the prior signed transition or the verified PVC binding or deletion progression above. It issues a fresh receipt with no mutation
transition, though a signed pending-deletion observation may remain until final absence. The host must separately authorize the next exact transition
immediately before its TypeKro effect; an expired receipt never authorizes an
effect by itself. When several claims need renewal, the host renews the target
claim last and authorizes its transition immediately after that renewal, so
reading a slower sibling cannot consume the target's short authority window.
The guarded TypeKro callback carries the stable Alchemy declaration id. The
host selects the claimed declaration by that id and verifies its execution
record and Kubernetes identity against the actual effect; drift in both fields
is still fenced. Unclaimed direct resources retain their ordinary Alchemy
lifecycle. The operation host serializes receipt consumption with each
guarded write under that lease. A failed guarded Kubernetes write releases the
lock, and a retry renews and authorizes anew. If renewal or authorization fails,
the operation stays fenced: concurrent sibling effects and cleanup surface the
first failure rather than obscuring it with a consumed-nonce error. Recovery
requires fresh discovery and a new operation; the consumed nonce is never reused.
A proven absent delete makes no Kubernetes delete
request. For a proven absent server-side apply, the host grants create-only
authority and TypeKro sends an atomic create; other patch forms cannot use
that authority. Direct resources outside the infrastructure claim do not acquire this
authority. Retries and cleanup obey the same rule.
The operation host observes every direct Kubernetes effect, including effects
from declarations outside the claimed set. An unclaimed effect whose actual
native API identity overlaps any claimed resource is fenced before the API
call. Its ordinary Alchemy replacement policy remains independent of this
overlap check.
A cluster-scoped generated node without exact claim, declaration, and receipt
coverage is invalid even when a caller
constructs the graph directly. Cleanup follows typed infrastructure class and
graph lifecycle ownership. This contract does not add target or
installation-discriminator authority. The selected profile and concrete typed
provider binding remain the only assembly policy inputs.
