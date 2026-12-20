# Bounded standalone runtime bundle programs

The workflow emitter prepares and finalizes each worker independently, while at most two workers in one selected graph/generation share a fresh esbuild program. The internal two-entry policy is conservative pending peak-memory measurements; no application/profile/env/HTTP input chooses it. Source/plugin proof is freshly constructed for every batch, never reused from another generation. Mixed graph objects and normalized output collisions refuse before worker files are written.

Every worker remains a standalone MJS plus map (splitting=false). Source digests and retained container payloads are computed from that worker's actual bytes. Provider ownership follows the same first-worker order. Artifact manifests, private modules, readiness, credentials and signal declaration metadata remain per worker.

Each recorded esbuild metafile follows only that entry's full input dependency graph, including parsed/tree-shaken modules, and that worker's MJS/map outputs. It is not the whole batch and is not approximated by output.inputs. Source entry paths are canonicalized for macOS logical/physical aliases; output paths stay those of the requested build. Unexpected outputs or shared chunks refuse.

The tiny real-esbuild metadata probe has run. Full real workflow emission, repeat digests, private-constructor/callback provenance, ownership and packed source/map checks remain qualification gates. Batch peak memory and original compile-time savings are unmeasured; fewer duplicate builds are a structural improvement, not an original journey result.

Stream processors use the same scoped metadata helper after every source preparation has settled. Their runtime builds are bounded to two entries; the separate dependency-closure capability probe remains unchanged. Preparation failure is returned only after all in-flight preparation work joins. Finalization within a batch also joins all entries before returning an original failure. A failing preparation prevents runtime batch emission, so error selection across preparation and later build phases is now explicit; no partial runtime outcome is published. Other reactive families keep the existing single-entry helper.

The original application may have only one workflow group; no workflow-specific savings are claimed. Stream batching targets the processor family, but neither original compile savings nor peak memory are measured until qualification.

The workflow batch captures its entry list and common scalar/options array before the first await; caller mutation cannot redirect later preparations/builds to another directory, entrypoint or batch membership. Nominal graph/configuration objects retain their original identity and are not cloned into new authority.
