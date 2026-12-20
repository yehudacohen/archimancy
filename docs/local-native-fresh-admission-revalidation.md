# Existing fresh admission and startup revalidation

Source candidate only: no standard regression run, semantic typecheck, normal
artifact, installed startup or performance improvement is qualified here.

The public `admit()` path still performs a complete issuer selection and validates
exact selected bytes, migration and durable frontier. An emitted-generation
cache hit still runs its validation callback afresh; it never caches a parser,
import-resolution, byte-currentness or authority proof.

Previously, startup called `admit()` and then acquired its operation claim. It
selected again under that claim, observed the complete host/resource inventory,
then selected again before its original activation CAS. For an already-persisted
fresh blocked record, the first two selections both revalidated the same
admission, with the under-claim one required to cover claim acquisition.

The Source descendant reads only a possible existing record before the claim.
It uses this path only for the exact supported authority schema/operation,
fresh-environment blocked migration, and absent epoch, pending transition,
execution and application execution. This read is not a currentness proof.

After acquiring the original claim, startup keeps its original exact revision,
selection and frontier fence. Its first **full** issuer selection also applies
the shared existing-admission validator, including exact migration JSON and
selected bytes in addition to digests. The original complete late host/resource
observation and second full selection remain in order before activation CAS.
No selected result or proof is lent across the observation.

A missing record keeps initial admission's original store CAS and separate
claim, because the activation claim's transition writer cannot mint a first
blocked record. Nonfresh, retained, stopped, active, execution and unresolved
frontiers keep their existing admission paths and refusals. There is no new
public option, cache, runner, parser service, retry, baseline or authority token.
No parser/input/heap/deadline limit, import-resolution, byte/inventory proof,
physical absence, credential or lease-renewal rule changes.

The expected saving for the eligible existing-record path is one issuer
selection before claim acquisition. Both full selections under the claim remain.
That is a Source call-count change, not a measured time saving; the emission cache
already prevents an identical cached generation from being emitted again.
Preflight phase totals remain inclusive, and input-byte observations are not
unique file counts or exclusive CPU attribution.

Twelve tiny controls executed the actual extracted shared existing-record
comparator with inert record DATA and execution-shape validator stubs. Whole-file
type erasure also parsed successfully. Those controls did not run an issuer,
claim, observer, SQL, provider or activation. Five ordinary regression tests are
authored for call ordering, new-record behavior, changed selected bytes/full
migration, a revision race and the post-observation mutation fence; they are
unrun. The earlier exact artifact and in-flight consuming lifetime are unchanged.
