# Emitted runtime file contract

`container.executionFiles` is optional data in a compiled runtime artifact and
TypeKro bundle reference. Version `archimancy.runtimeExecutionFiles/v1alpha1` records
the maintained emitter's selected launch/build files under one container context.
Its coverage is exactly `emitter-managed-files`. It is **not** an assertion that
arbitrary native filesystem access or external module resolution is closed.

Each row records a plain context-local filename, closed file kind, measured byte
count, permission mode and SHA-256 digest. There is exactly one entrypoint,
Dockerfile and `.dockerignore`; an optional retained payload, selected source map
and migration SQL each have their own kind. Kinds and filenames are unique.
Rows are sorted by filename and the complete data contract has a deployment-value
digest. The parser returns a frozen data snapshot, checks exact fields/version/
coverage/digest and refuses accessors without invoking them. A caller can also
construct valid data; no nominal producer or lifecycle authority is minted.

The query-gateway producer opts into recording this contract. Other generated
families keep their existing behavior unless their maintained emitter explicitly
opts in. Container tags, Dockerfile content, commands and runtime file placement
are unchanged. Only a map selected for the runtime or OCI build is recorded, including in a
shared context. Image-excluded maps are diagnostic files and may be removed by
the disabled-map policy or encoded in the debug capsule. Packed entries record actual bootstrap and payload bytes; SQL and pinned
image identities continue through the existing migration contract.

Recording hashes the actual selected regular files through bounded descriptor
reads, verifies descriptor/named stability and rejects links or concurrent changes.
The context directory and every selected file must belong to the effective reader
uid, with no group/world write or special permission bits; unavailable uid refuses.
The uid is checked again after reading.
Permission-policy refusal during optional producer recording omits this field
instead of chmod of an existing shared context. This covers umask-derived
group-write modes. The strict capture/verifier still refuse unsafe permissions;
a present contract is never silently dropped by the reader. Links, detected
mutation, malformed schema and I/O failures are not optional omission cases.
With umask 002, group-writable producer outputs omit the contract. A resolver
must require its genuine presence or keep the clean/ineligible path; it must not
infer or construct missing execution-file evidence.
Omission supplies no reuse or outside-context qualification. The serialized identity remains content
hash, size and mode, not an inode or custody grant. These checks cover the context
and selected files, not ownership or custody of every ancestor directory.
It does not accumulate whole executables/maps. The cloud bundle reference carries
the contract unchanged. The shared artifact reader snapshots a present contract,
binds its entry/Dockerfile to the selected paths, and rechecks every listed file
before native preflight. A malformed present contract refuses; legacy omission
remains compatible. Error codes omit paths and file content. This is a point-in-
time check; the existing generation/currentness boundaries still own later use.

## Relationship to Local M2

The contract deliberately distinguishes selected launch/build inputs from emitted
authoring sources, manifests and esbuild metadata. Those other files remain in the
complete generation inventory; they are not silently deleted or rewritten.
Equality of this data can survive generation-path changes, but it is not yet used
as an M2 candidate key. Selection still requires the complete context inventory
and the unchanged location guard. Real query bundles still import `fs` through
the PostgreSQL client and remain ineligible. Outside-context dependency and
filesystem proof, per-root pin retirement and the real emitted-query/API/PID gate
remain open before any M2-capability or public generation-policy claim.

Source/filesystem tests cover actual container emission and cloud/native reading,
with native preflight alone replaced by an inert seam. They do not establish an
actual compiler-worker handoff, execute SQL/native payloads, or qualify a live
application. A source-only regression also runs the actual authored query producer preparation/
finish and container emission with bundling alone inert, and checks that a stream
worker omits the field. The real bundler/Worker producer handoff still needs the
next claimed emitter gate; inert bundle bytes do not qualify a runtime closure.

## Early policy consistency checks

The composition compiler applies its map policy to each completed query artifact
and strictly verifies any present execution-file contract before later emission
batches or families. This uses the same policy/link checks as final composition
processing. Standalone emitters retain their diagnostic defaults. Contracts are
not repaired or dropped after capture. After the retained debug capsule is
packed, contracts are checked again before artifact storage and parent handoff.
The parent still independently verifies the handoff before native preflight.

Early failures report `LOCAL_RUNTIME_EXECUTION_FILES_INVALID` with closed family,
emission index, stage (`post-policy` or `post-packing`), check and file kind. The
index during emission is a completion ordinal, not the final manifest index. Raw
filesystem causes and paths are not attached. Current opt-in coverage is query
gateways; this is not complete filesystem or outside-context dependency proof.
The ten-query authored-graph source regression uses inert bundling. The matching
real-bundler/isolated-parser smoke remains an explicit claimed checkpoint gate.

The early closed diagnostic survives the compiler Result and nonce/binding-bound
child reply. Its optional IPC field accepts only the exact bounded grammar and
known check/kind/stage vocabulary; other compiler messages stay generic. No raw
error text, nested filesystem cause or authored path crosses this diagnostic seam.
The prepared real owned-child transport test remains unrun on this source head.
