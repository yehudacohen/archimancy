# Shared runtime chunks

The compiler bundles every workload program of one runtime family in a single esbuild pass
(`packages/compiler/src/bundling/runtime-entry-group.ts`). The families are the workflow workers, the HTTP
servers and the reactive workers (stream processors, feed, projection and schedule-control workers, and query
gateways outside Local). Code that more than one program reaches, and every lazily imported module, is emitted
once under `<family>/shared/chunk-<hash>.mjs`. Each program's own output, `<family>/<workload>/<entry>.mjs`,
imports those chunks by relative paths. No emitted import names a path outside the family directory, and no
packed program reads its authoring tree.

## A workload's files

A workload's closure is its entry plus every chunk it can load, statically or through a lazy `import()`. The
compiler records it as the workload's `archimancy.runtimeExecutionFiles/v2alpha1` table (at most 1,024 files) and
scopes the workload's metafile to it, so native packages, framework credentials and source maps follow the
code the workload can actually run.

The image is built from the family directory. The workload's `Dockerfile` and `Dockerfile.dockerignore` sit in
its own directory; the ignore file admits exactly that workload's files. The entry runs as `/app/<entry>.mjs`,
like a standalone workload, and each chunk directory is copied in one layer to the place the entry's relative
imports point (`../shared/` from `/app` is `/shared/`). Local runs the same files in place.

## When a program stays standalone

- A warm Local body owner keeps one esbuild context per artifact, so an affected-only rebuild selects the same
  standalone build as its initial emission.
- A selected Local workflow qualification and a witnessed Local HTTP build each prove one program's own inputs.
- Local query gateways keep their member-linked program (`members.mjs`) for in-place member replacement.

A grouped program is never packed into a retained single-file payload; its closure is ordinary ESM files.
