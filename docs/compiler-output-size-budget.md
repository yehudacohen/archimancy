# Compiler-generated container output budget

Generated application bundles are emitted into the workload artifact directory,
which is also the Docker build context. The compiler writes one deployable
bundle and, when requested by the emitter, one external source map there. It
does not copy the bundle into a second `container/` directory. The generated
`.dockerignore` allowlist sends only the deployable bundle, the selected source
map, the Dockerfile, and the ignore file to the image builder; other generated
diagnostics remain outside the image input.

Source maps and generated source are compiler diagnostics. They remain available
in an explicitly retained artifact directory when a receipt or debugging
campaign requests them. A qualification/check campaign should use an ephemeral
output lifecycle and preserve a retained directory only when its evidence
requires those diagnostics. Runtime images include a source map only when the
emitter explicitly sets `includeSourceMap`; the default image input excludes it.

The deploy contract is unchanged: the returned artifact keeps the original
bundle and source-map paths, the Dockerfile references those paths by basename,
and the container image digest includes the Dockerfile and any included map.
The source file is never replaced by a symlink or APFS clone, so a portable
Docker build receives the same bytes as the compiler emitted.


When a full compilation selects no source maps, completed reactive artifacts
apply that existing policy before later emission batches or families, including
ordinary workers without optional execution-file metadata. This changes map
retention timing, not readable runtime bytes, packing selection or execution
eligibility. Present execution-file contracts are still verified and may not
degrade to omission. Standalone emitters keep their normal diagnostics unless
the compilation policy scope is explicitly selected.

Early finalization checks that the artifact directory is within the selected
output root and rejects nested path aliases before removing maps. These are
pathname checks, not a kernel-atomic sandbox against arbitrary same-UID mutation.
A bundler batch can still create transient output before finalization; this
policy does not guarantee that a particular application fits a byte/entry cap.
