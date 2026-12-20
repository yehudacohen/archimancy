# Publishable package source inputs

Maintained package builds select working-tree files from the Git index and the
tracked `publish-source-inputs.json` declaration. Index membership does not
require a clean working tree: an ordinary edit to a tracked input is compiled
and hashed as it exists. Staging or committing unrelated private drafts is not
required to build a public package.

The TypeScript configuration uses its normal includes, excludes and inherited
configuration, with a catalogue-backed directory provider before any source
glob can walk the filesystem. Program imports, reference files, configuration,
source provenance and pre-pack verification use the same guarded reader.
Untracked files that are not inputs may remain untouched. An attempted import
of an undeclared existing file refuses before its body is opened; it is not
silently omitted from a successful compilation. Symlinks, conflicting input
metadata, missing declared files, catalogue changes and content changes during a build also refuse.

Bun package-local `node_modules` directories under tracked workspace package
manifests retain normal dependency lookup and local-version precedence. The
reader admits their directory traversal without broadening physical file-body
trust: dependency-store files retain the existing dependency-root rule, and
workspace aliases still use the declared Source catalogue. An untracked file
in a dependency namespace does not become a Source input. Namespace roots are
ordinary owned directories, not symlinked alternate Source roots, and their
identity/currentness is checked through the build.

Generated inputs can be untracked when declared explicitly. Each declaration
names the exact workspace-relative package `src` member, byte length and
SHA-256, plus a tracked producer path and its SHA-256:

```json
{
  "schema": "archimancy.publishSourceInputs/v1",
  "generated": [{
    "path": "packages/example/src/generated.ts",
    "bytes": 123,
    "sha256": "<64 lowercase hexadecimal characters>",
    "producer": {
      "path": "scripts/generate-example.mjs",
      "sha256": "<64 lowercase hexadecimal characters>"
    }
  }]
}
```

The producer is not executed by this declaration. Its identity and the exact
output bytes are checked; generation must happen through its own supported
command. Invalid declarations and producer identities refuse before reading
the generated body. A declared size mismatch refuses before opening it; a
same-size content mismatch necessarily reads the declared bytes and refuses
before parsing/emitting them. There is no wildcard generated-input exception.
Tracked generated files remain ordinary inputs unless explicitly declared for
the additional producer/content checks.

The source file table retains normal tracked assets. Selected scaffold copying
uses that table rather than recursively walking source directories. The two
maintained public scaffold `.env.example` files retain their exact existing
exception; private environment files cannot become inputs through the new
declaration.

Build provenance keeps its existing schema and source/closure/configuration,
lockfile, producer and dist hashes. The input declaration and reader are added
to its build inputs. Pre-pack verification recomputes the current guarded
closure and bytes; an older provenance record missing those inputs requires a
normal rebuild. That prospective refusal does not rewrite or invalidate the
historical evidence of an older artifact.

Selected builds retain staged output publication, rollback and uncertain-output
custody. Full-cohort builds use the same guarded program frontend and per-package atomic publication. Their uniquely owned scratch root never deletes the common build directory or another selected build's retained recovery data. This input
selection is a maintainer build contract, not an application/profile setting,
execution grant, package publication, or a reason to read protected drafts.

The maintainer reader can expose a fixed failure check and operand role only
for its exact originally thrown Error identity. It never reads error messages,
stack, cause, paths, configuration or foreign error fields. Matching text,
cloned errors and caller-shaped values are not diagnostic issuance. This
projection changes no input eligibility or exception semantics.

The guarded TypeScript host treats optional ancestor `package.json` existence
probes outside the admitted filesystem as absent. This is a metadata lookup
boundary, not an input exception: the reader still refuses outside bodies,
explicit source reads and configuration reads. Unknown workspace files and
untracked package outputs retain their refusal; foreign errors are never
converted to absence by matching their text.
