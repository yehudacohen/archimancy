# Local fixed backing: settlement and host preflight

The macOS fixed 1GiB sparse APFS backend proves exact source-file ownership,
geometry, UUID, device topology and mount location before non-forced detach.
A command exit is not attachment retirement. The provider now polls the exact
image-path attachment entry with 50ms exponential backoff capped at 1s, for a
30s settlement budget. A successful detach is not redispatched. A joined nonzero
exit permits at most three commands, each after the complete custody proof.
Unknown failures and lost currentness are not retryable. No force or name-based
cleanup is introduced. Command subprocess close is still joined after timeout;
this does not promise an OS process-close deadline.

Attach visibility has the same bounded observation window. Concurrent identical
mount requests join; a repeated active mount revalidates custody. Repeated exact
detach re-proves absence and the original empty placeholder. A newly attached
image after completed detach is refused, never adopted or detached by that call.

Source-registered controller failure diagnostics retain the member, invocation
phase, attempts, observation count, elapsed milliseconds and closed command exit
class. `MOUNT_NOT_READY` distinguishes the container effect guard from the later
stopped-custody observation. Original60's retained diagnostic has neither stack
nor member/phase: its exact setup/teardown invocation remains unproven. The source
has setup read-only probes in fresh image, retained image, mount and delete;
`stoppedObservation()` can add `MOUNT_NOT_READY` after incomplete setup.

## Cheap host qualification before a long compile

The public host API `probeApplicationLocalFixedCapacityHost(privateRoot, signal?)`
from `@archimancy/deployment-alchemy/local-postgres` exercises the same production
custody code in a unique private disposable directory: create, mount, prove
capacity, write/fsync a marker, detach and exact delete. Its image is 1GiB virtual
and sparse; it uses the supported geometry rather than assuming a smaller APFS
image proves this backend. It never inspects or alters an application backing.
The host may call it before admission to fail before discovery. This call has
physical host-disk effects and must run inside the host owner's authorized effect
window; it is not part of a no-effect source rehearsal. On selection of
fixed backing, the native issuer automatically runs it before expensive source
emission, packing and executable preflight. Selection itself requires discovery;
this automatic path cannot promise failure within seconds of `admit()` entry.
Success is captured once per issuer lifetime, not reused across API lifetimes.
It is host health evidence, not proof a later mount cannot fail.

The apply signal cancels probe setup; issuer close aborts setup and joins the same
probe promise through exact cleanup. A cleanup/setup rejection remains observable
from close; an unused issuer close creates no probe.
A failed probe whose retirement cannot be proved remains quarantined under its
private `fixed-backing-host-probe-*` directory. Empty failed-create skeletons are removed with rmdir only. A failed
retirement writes/fsyncs a private 0600 `quarantine.json` diagnostic where custody
still holds; this record grants no adoption/deletion authority. Any nonempty prior
probe directory (also a crash before that record was written) makes the next probe
refuse `LOCAL_FIXED_BACKING_HOST_PROBE_QUARANTINED` before creating another image.
Concurrent probes owned by this process remain allowed. No recursive deletion or
invented manifest is permitted. Preserve both setup and cleanup causes.

Operator steps for a quarantined host probe: keep joining the owning issuer close;
preserve its private root and the probe directory/journal; provide the private
location and closed cause/phase to the Archimancy owner for exact-custody disposition.
Do not manually detach, remove image files, delete the directory, edit the journal,
or retry that root. A new private root is not retirement of the old one. There is
currently no public automatic sweep/cold-adoption route; attached or partially
created images require the owner's qualified cleanup route. This deliberate
quarantine is an incomplete cleanup outcome, never a success receipt.

## Partially retired application roots

API close is not physical retirement. Do not replay a quarantined root or invoke
manual `hdiutil`, remove Alchemy state, fabricate an image manifest or change
retention to delete. A start that failed before Ready is cleaned up with
`archimancy dev --discard-failed-start`; a root that reached Ready has no
multi-provider retirement route. Original60 therefore has no qualified
physical-cleanup route yet. The required
next input is a read-only inventory correlating original Alchemy rows, persisted
fixed-backing identities, signed manifests and current exact attachments. If the
fresh-image read-only detach failed before manifest publication, an unsigned file
alone cannot supply the missing authority. The Archimancy owner must qualify an
exact custody route before physical cleanup; consumer re-keying preserves rather
than retires that old custody. No retained data is deleted by this slice.


A late custody/foreign-device refusal is preserved as that refusal even if its
observation crossed the settlement deadline; only deadline cancellation is wrapped
as incomplete settlement. An attachment externally removed during an owned scope
may count as detached only after manifest/file identity and the original empty
placeholder are proved; it never authorizes an effect on another attachment.


`createApplicationLocalFixedCapacityHostPreflight(privateRoot)` is the focused
backend-owned lifetime used by the native issuer. `check()` memoizes one probe;
`close()` aborts setup and joins the same probe through cleanup. It accepts no
probe callback or application binding. Both host APIs remain preview surfaces.
The backend owns this lifecycle; the compiler bridge composes it.


The supported public diagnostic is
`controller.admissionObservation()?.fixedCapacityHostProbe`, also included at
`(await controller.admit()).admissionObservation?.fixedCapacityHostProbe`.
It contains only `state: running | ready | failed` and numeric `elapsedMs`.
Reading it performs no new probe, discovery, authority lookup or state write;
the last observation remains readable after close. It is process-local and is
not added to the compiler Worker/durable compilation sink protocol. Persist the
returned public admission result in the owning intake receipt when needed.
`ready` means that earlier disposable probe completed, not current application
mount health, fresh-execution authority or a continuing readiness grant.
