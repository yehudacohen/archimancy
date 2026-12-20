# Compiler output lifecycle

`archimancy build` accepts `--output-retention ephemeral|retained`. Deployable
paths retain output only when retained is selected. When omitted, paths under
`.archimancy/*` are qualification/check output and use an exclusively owned run
directory under `.archimancy/runs/<run-id>`; the helper removes that exact run on
success, failure, or interruption. Existing retained output and sibling runs
are never pruned. A retained qualification artifact must be requested
explicitly with `--output-retention retained`.

`archimancy plan` and `archimancy deploy` compile a composition that their next
phase must read. Their internal build explicitly retains that output even
when `--out-dir` is beneath `.archimancy/`; the ephemeral default applies to
standalone `archimancy build` qualification runs.
The default Kubernetes `archimancy plan` creates a distinct owned retained run
under `.archimancy/plan-runs/` for each invocation. A configured deployment
output directory remains the source of any prior deployed graph for migration
planning; it is not reused as this plan's compiler output. An explicit
`--out-dir` keeps the caller-selected output path. Previous plan runs and
deployed output remain retained and are not pruned after a failed or repeated
plan. `archimancy deploy` still uses its selected deployment output directory;
its retained generation handoff remains a separate lifecycle obligation.

Runtime-only public gateways place their executable command handlers in the
ApplicationHost artifact. The command contract is declarative and has no
execution-boundary identity; credential requirements attach to the handler,
not to that command declaration.

The selected lifecycle is forwarded into every compiler artifact inventory.
The 700 MiB retained-output budget continues to fail closed for retained output
before publication or deployment can consume it. Ephemeral qualification output
is inventoried as ephemeral and is not rejected by that retained-publication
budget; no transient or peak-usage ceiling is implied. A separate transient
ceiling would require its own explicit option, measurement contract and docs.
An existing inventory and its owned run identity cannot be switched between
ephemeral and retained.

When a retained build regenerates a workload into the same output directory,
its compressed runtime, optional source map, entrypoint stub, diagnostic
archive and capsule index replace only regular compiler-owned members. Each
replacement is written to a unique sibling stage and renamed after its bytes
are complete; a leftover stage from an interrupted attempt is never an input
or a reason to reuse older payload bytes. A pre-existing symlink or special
file at a member path fails closed. A crash between member replacements may
leave incomplete output, so the full artifact inventory and publication checks
must still pass before deployment; this retry behavior is not a transactional
publication claim.

The ownership marker is created with an exclusive file operation. Cleanup first
verifies the run identity and absolute path recorded by that marker, so failure
to acquire a marker cannot remove a pre-existing directory. It also verifies
that cleanup uses the marker's original lifecycle. The helper owns
only its run directory and does not prune source, runtime state, application
data, or another process's output.

Function-native HTTP, MCP and AI agent emission start each workload in its own
artifact directory. Before a multi-workload emitter resolves or rejects, it
waits for every started sibling to finish, including when a later workload
fails synchronous contract validation or one fails asynchronous bundling or
file output. It reports the first failure in graph order and preserves that
order for successful artifacts. Thus a caller may clean its exclusively owned
ephemeral run after an emitter rejects without racing a sibling write. The
output-run marker must still match exactly; settlement does not authorize
cleanup of another run or retained output.

The same join-before-rejection rule applies to concurrent reactive workload
groups, Job/managed-model/processor callback writes, schedule-control modules,
and ApplicationHost web-asset copies. A synchronous source-generation error or
asynchronous file/bundle failure must finish already-started siblings before
the enclosing emitter rejects; the pipeline then advances to the next group
only after the current group settles. Sequential processor and migration
groups do not start another group while the prior one is active. This rule
does not claim that an unawaited task launched inside a callback is owned by
the compiler output run.

For the target-free `local` application profile, the compiler also applies the
source-map policy to every generated application runtime (HTTP, processors,
workflows, reactive runtimes, agents, and the remaining application workers).
Optional runtime `.map` files are omitted from retained output and their
manifest references are omitted with them. Normal and other profiles continue
to retain external maps.

Retained Local output records generated paths relative to the containing
manifest. The debug capsule labels esbuild files under the output with
`<output>/` and omits temporary source map outputs when maps are disabled.
The artifact inventory records logical bytes and digests
independently of filesystem allocation. Local workers resolve their private
configuration members against the working directory set by Local. The
generation key identifies compiler inputs. A unique directory suffix keeps
concurrent writes independent.

When a concrete profile is selected, graph discovery and compilation validate
every authored model/query/stream/schedule provider connection against that
profile's selected typed bindings before accepting generated output. This is
independent of which emitters happen to run: an application with no local
processor or migration must not emit a deployable bundle for an unbound named
database, and a valid unrelated provider cannot mask it. An explicitly bound
named database remains valid. Selection never borrows an unselected profile's
provider, picks a database by graph order, or adds an installation/target
fallback. A rejected ephemeral build retains the same owned-run cleanup rules.

Generated query callers (typed HTTP callbacks, workflows, and agents) share a
single execution-gateway selector. When an exported browser query is also
exposed through an inferred internal HTTP callback receiver, generated service
callers use the internal receiver's placement and cursor-Secret authority.
Multiple inferred receivers, or multiple public gateways without an inferred
receiver, remain ambiguous and fail closed; graph order never selects one.

Generated AI agent bundles remain self-contained and minified with retained
function names and an external source map. The emitter does not add an
artificial short-line wrap to the emitted JavaScript: line breaks are a
presentation choice, not runtime, validation or identity authority. The
unchanged strict positive worker byte budget is measured on the actual emitted
artifact.

Selected-profile connection mapping projects only the authored identities and
provider/consumer fields required to resolve exact model/query/stream/schedule
database bindings. Unrelated optional Secret metadata, callbacks and private
live handles do not enter that projection or invalidate a connection through
whole-graph serialization. Projected present fields and the selected
implementation plan remain canonically snapshotted; missing, mismatched or
ambiguous typed bindings still fail closed before generated output.
An authored default provider's JSON `aliasOf: null` means no alias; it cannot
serve as a selected database binding. Local profiles that consume that default
database must explicitly provide `TransactionalDatabase`.

## Installed native packages

Generated Node workloads inspect the installed package selected by the import.
An installed `.node` file, enabled `binding.gyp`, declared prebuild layout or
platform restrictions on the package or an installed optional dependency keep
its loader in the package tree. npm uses `binding.gyp` and platform fields to
select native builds. Bun installs the matching optional packages for the OS,
CPU and libc. esbuild leaves the resulting imports to Node so package-relative
paths and the package's dependency lookup retain their meaning. [npm package
metadata](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/), [Bun
platform selection](https://bun.com/docs/pm/cli/install#platform-specific-dependencies%3F),
[esbuild on bundling for Node](https://esbuild.github.io/getting-started/#bundling-for-node).

Local modules use the path already selected by application or compiler
resolution. Native imports in a captured server build must have an owner in
that installation's declared dependency closure. Vite uses the same package
evidence for its [SSR externals](https://vite.dev/config/ssr-options.html).
CommonJS facades keep their original require conditions, and nested loaders
stay with the installed owner that can resolve them. For generated module tables,
relative imports still use the exact compiler-owned inventory. Availability
and source checks run without evaluating installed loaders.

Generated Node images keep portable package specifiers for retained native
imports. The compiler projects their exact Bun lock entries and optional
platform dependencies into the existing Dockerfile. The dependency stage uses
the same OS, architecture, libc and Node base as the final workload. A frozen
Bun install materializes the package tree before the image copies it. The
Dockerfile and its locked inputs contribute to the existing image digest.
The EKS artifact builder selects linux/arm64 through its normal OCI interface.
Captured Vite hosts use the same install stage and retain the original web
artifact digest as their web input identity.
