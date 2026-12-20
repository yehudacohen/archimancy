# Local artifact output placement preparation

The internal `describeArtifactOutputPlacement` helper describes supplied compiler
output bytes independently of a compilation-generation directory. Its identity
includes the relative member names, modes, digests and selected entrypoint.
Changing any of them changes the identity; ordering and the absolute generation
root do not. The host limits the output count and byte total. Escaping paths,
duplicates and concurrently writable shared byte arrays refuse.

This description is not a complete execution-footprint proof. It does not inspect
external or native modules, attest the executing supplier, publish files, pin an
old generation, establish immutable filesystem custody or grant workload authority.
The prepared cache still compares exact output paths, and native reuse remains
disabled. A producer must close those dependencies and publish to a stable owned
location before this identity can participate in unchanged-process update.

The prepared read-only reproof streams each supplied asset through64KiB descriptor
reads and at most one growth-probe byte. It checks the exact member set, private
0700 directory epochs, regular-file UID/mode/single-link identity, content digests
and descriptor/named-file identity before and after reads. A copied description
refuses before file inspection. These are point-in-time checks, not a kernel-atomic
lease against later same-user writes. No publisher, retention pin or native
same-process update has been qualified. Symlinks, hard links, extra members and
ambiguous files refuse without deleting or repairing them.

The prepared publisher holds an exclusive private-root lock for its host lifetime.
It snapshots supplied bytes, writes and fsyncs a complete unique0700 object tree,
then commits a content-keyed0600 pointer with an exclusive hard link. Existing
pointer names are never replaced. A new lifetime reuses a placement only after
matching the complete fresh description and re-proving all files. This is cached
byte reuse, not retained provider adoption or an execution grant.

Pins retain that publisher lifetime; closing with active pins refuses, and a
released pin cannot pass a subsequent or concurrently finishing reproof. There
is no eviction or stale-lock recovery. Quotas measure actual private file sizes
including orphaned objects; full or ambiguous storage must fall back to clean
emission. Cleanup touches only exact files/directories created by the failed
attempt; uncertain residue is preserved. These checks assume a trusted private
host root and do not promise kernel-atomic isolation from arbitrary same-user
filesystem mutation. Native issuer/emitter wiring remains disabled.
