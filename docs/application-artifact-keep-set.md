# Alchemy artifact keep-set

inspectApplicationAlchemyArtifactKeepSet({ root, stack, stage, resourceFqns })
reads only explicit resource keys in the existing private Alchemy state store.
Its issued result has an immutable manifest with schema
archimancy.alchemyArtifactKeepSet/v1alpha1. Call
assertApplicationAlchemyArtifactKeepSetCurrent(result) under the existing
owning operation lease immediately before using the snapshot. A copied result
or serialized manifest cannot pass this check. The check reopens original
state members, compares descriptor identity and full bytes, and detects missing,
new or changed selected versions. It creates no lease and does not make later
filesystem/provider work atomic.

Each resource version is labeled current, previous, last-successful or
previous-successful. Known Archimancy.Build output attributes preserve the opaque
baseline/artifact reference pair. Known Archimancy.ContainerArtifact attributes
preserve immutable image references; its typed props.context preserves the
local build context. Paths and resource identities are operator-private.
Arbitrary output strings, credentials, graph bodies and configuration are not
recursively exported or guessed to be paths.

The existing resource-state writer prospectively records successful artifact
outputs in bounded-name success versions alongside current/backup state.
Transitional or failed states cannot replace that version; identical successful
output identities do not rotate away the previous successful version. This is
state history at the original persistence seam, not a second artifact registry.
A provider created/updated record is resource success, not application Ready or
a live Docker/Kubernetes observation.

Coverage is explicit-resource-keys-only. Missing current records, unmapped
resource kinds and incomplete artifact records remain visible. Build reference
pairs do not resolve to local files without the owning compiler store. The outer
Archimancy.Build persistent compiler and normal CLI selection remain unselected;
this interface does not pretend they register every customer output. Generated
deployment/provider outputs use the existing live Alchemy state seam. Older
state may have only a previous backup and no success version; do not relabel that
backup as a proven last-good build.

This is an additive keep fence. deletionAuthority, liveUseCovered and
legacyArtifactsCovered are always false. Graph absence never permits removal.
Augment it with current/last-good deployment and build identities, active
installations/consumers/processes/leases/pins, Source/history, explicit recovery
and fallback, private/shared/data and authentic host/provider evidence. Unknown
legacy outputs require a reviewed bounded class/adoption method. Cleanup
ownership, full identity/link/open/use checks, quarantine and retention policies
remain unchanged. No deletion, Docker query, provider cleanup, graph evaluation
or artifact execution is performed.

The native API uses a different existing state owner. Its
inspectApplicationAlchemyOperationalArtifactKeepSet(originalBorrowedLease,
{ stage, resourceFqns }) projects the same typed manifest with
stateStorage: operational-journal. Call the corresponding
assertApplicationAlchemyOperationalArtifactKeepSetCurrent under that SAME
original owner lease. It compares actual atomic-record revisions/bytes and
checks lease currentness before and after; serialized hashes are insufficient.
The producer registers at the existing operational StateService.set CAS: current
value and two successful versions share one original journal record/revision.
No side table, extra key or independent coordinator is introduced.

The known Archimancy.Local.ApplicationProcess props.sourceArtifact contract
preserves its exact runtime source path/digest. It does not infer an artifact
from argv/cwd or establish PID custody. Other native provider/data resource
kinds remain unmapped obligations. The public controller admission DTO exposes
neither a lease nor private FQNs: the native owner invokes this inside its
existing lifetime. Installed older artifacts do not acquire this Source API by
declaration; compatible producer adoption and consumer tests remain required.

For the existing Python cleanup actor the filesystem manifest also carries
sourceFence.kind filesystem-state: the exact stage directory and selected
current/backup/success-state paths, full-nine identity strings in
dev/ino/uid/gid/mode/nlink/size/mtimeNs/ctimeNs order, body SHA-256 or explicit
absence, and 4 MiB per-member/32 MiB aggregate bounds. An independently reviewed
hold-only reader can revalidate those exact owned, single-link0600 regular
members with no-follow descriptors, exact bounded reads/full hashes, named and
descriptor identities and the original directory before and after. Any error,
change, new formerly absent version or unproved input remains a hold. It must
authenticate the producer/scope/current inputs and augment other coverage; a
JSON-input hash or an old snapshot is not current graph/use proof.

The operational-journal fence intentionally has a different kind. It records
the original epoch and exact record keys/revisions/digests with
ownerReadbackRequired:true. It grants no Python SQL access or substitute lease.
Only the original native owner can perform that current record/lease readback;
until then the cleanup consumer preserves the native set as uncovered. This
limits an additive keep fence without blocking the existing original journey.

Successful history retains distinct output-reference versions. Status, PID or
instance churn with identical kept references does not rotate away the older
fallback. A last-successful row is an actual earlier successful resource record
for those references; it is not a claim about the latest instance's health.
On the first new write, an existing typed successful current state may seed
positive preservation history. This adopts no artifact bytes or build rights,
and legacyArtifactsCovered remains false.

The pinned Alchemy producer omits its optional resource kind on ordinary
created/updated records. The projection and both registration seams accept that
actual implicit-resource shape as well as explicit kind:resource. They still
validate the common resource identity/version/status/array fields. Explicit
actions, unknown discriminators, getters/proxies and malformed common records
cannot become artifact resources merely because kind is absent.

The normal native lifetime now captures after a completed Alchemy apply, using
its ORIGINAL borrowed lease and actual resources-stage keys from the existing
StateService. A single private metadata slot retains the issued snapshot. The
preview owner callback's optional artifactKeepSet method revalidates that same
snapshot; the existing private running-application callback and in-process
operation controller artifactKeepSet() forward it through ownerRead at Ready without adding a public controller/admission DTO, UUID or lease input.

Only metadata-capture failures are caught: they make cleanup coverage unavailable.
Application apply/readiness errors are unaffected and the ordinary final
authority check remains after capture. Capture is awaited; teardown joins capture and any in-flight private read
before retiring the original owner. It is not detached background work, and
captured is not a current/live-use claim. Generation/owner loss, changed journal
records, partial apply and close refuse readback. Actual installed native
capture/performance, producer artifact adoption and cleanup consumption still
require normal qualification and the real original journey.

The owning in-process controller's artifactKeepSet() takes no coordinates or
lease. It refuses before Ready, during update, after stop/close or owner loss,
and joins the existing owner-observation retirement barrier. The returned issued
object is private live readback, not a transferable lease or a deletion grant.
A cleanup consumer may retain the passive manifest as preservation evidence;
native currentness still requires this original owner, never raw SQL or a new
lease. Existing controller/SQLite regression controls for this forwarding are
source-added separately from the executed in-memory leaf tests; no installed
native result is inferred from either source inspection or these tests.

Readback also joins the existing update/recovery/restart queue for its complete
read-and-publication interval. Entry and queued Ready revisions must match.
A same-claim update cannot cross the final awaited lifecycle check and publish
an older snapshot as current: later updates join this read, while an update
already ahead in the queue changes the revision and refuses that read. This is
the existing generation serialization, not a separate metadata authority.
