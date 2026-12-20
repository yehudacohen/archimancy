# Local query compiler initialization checkpoints

The supported public `localRuntimeQueryCompilerInitializationFailure(error)`
reader projects only a diagnostic already issued for the exact returned error.
Call it at the owning catch before serializing an error into primitive fields.
Copies, JSON, a matching message and caller-authored fields cannot recover that
issued observation. It never starts, retries or authorizes a compiler operation.

`check: initialize` and `compilerInitializationStep: ready-wait` identify the
parent's await frontier. `compilerCheck: transport` is the parent's current
failure classification for valid child refusals as well as transport loss; it
does not by itself prove broken IPC. A `compilerPhase` of `source-closure-witness` means the
closure owner refused its witness proof, but the legacy phase alone does not say
which witness condition failed. It does not establish timeout, OOM, termination
cause, an exclusive CPU cost or that authored source changed.

The current Source preserves the closure owner's existing closed witness miss
in a phase such as `source-closure-witness-input-changed`,
`source-closure-witness-probe-changed`, `source-closure-witness-witness-bound` or
`source-closure-witness-resolution-unclosed`. These labels contain no path,
input, digest, endpoint, configuration, exception message, stack or raw cause.
An unknown or absent miss retains the legacy generic witness phase. Other
closure refusals retain their original phase; an unrelated miss cannot relabel
an external/resolver/module failure as a witness failure.

The same pure enum defines the child phase encoder, parent startup/refusal
decoders and issued public error projection. It loads no filesystem/compiler
implementation in the pre-bootstrap diagnostic corridor. The existing witness
module reexports its previous type/reader from this shared pure definition.
Actual witness collection/revalidation, finite limits, sticky checkpoint state,
original failure identity, accepted-work joins and own-group custody are intact.
A diagnostic packet cannot satisfy Ready, prove liveness/currentness or extend a
watchdog/deadline. No native retry, admission or guard bypass follows from it.

A witness-limit label identifies a finite envelope refusal; it does not prove
which count/byte limit or justify raising a cap. A changed-input/probe/link label
does not identify a file or the actor that changed it. Diagnose the actual
recorded condition through its existing supported owner, retaining private
Source/configuration and original failed evidence. An earlier generic diagnostic
cannot be retroactively assigned a new specific label.

Focused Source controls cover every existing miss through actual packet
encoders/decoders and issued public projection, wrong correlation/extra fields,
unknown values/getters/proxies, and the real boot catch behind explicitly inert
closure/discovery seams. They also retain refused-producer joins and original
errors. These checks are not a real isolated compiler/native application,
installed artifact, original consumer Ready or save-to-response qualification.
