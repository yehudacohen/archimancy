# Isolated application discovery

Module-local helpers used as spread operands, such as
`const intent = { ...projectIntent(input) }`, are callback dependencies. Discovery
retains those helpers and their transitive dependencies for generated model
`beforeCommit` policies and other serialized callbacks. Helpers need not be exported
to work around capture. Object/array/argument spread is distinct from member access
such as `input.title` or `input?.title`, whose property names are not free bindings.
The workflow regression compiles a native model policy and executes its emitted
callback in Node; it does not qualify the workflow engine or database transaction.

Named callbacks declared inside an installation factory may also call immutable
sibling functions. Discovery retains those declarations and can specialize an
immutable factory result to the exact statically referenced member. The selected
member is rebound only from explicit constructor object properties, and its
reachable imports, constants, and capability bindings are emitted in source order.
The emitted selected object retains the authored `Object.freeze` boundary, and any
executable `this` expression in a selected member is rejected through syntax-tree
analysis; comments and strings containing that word remain inert.
Dynamic member access, duplicate callback declarations, mutable sibling state,
unmatched constructor parameters, and ambiguous returned objects fail closed.
This keeps unrelated factory branches and authoring-only application/profile state
out of generated workers.

Vite discovers the authored application in a short-lived Node worker. The worker
returns the same structured graph and export metadata as ordinary compiler discovery,
then terminates before Vite generates its facades and starts hosting. This releases
the authored ESM module cache and compiled schema validators instead of retaining
them alongside the development server for its lifetime.

`discoverApplicationGraphWithExports` accepts `isolation: 'worker'`. Without that
option it retains its in-process behavior. Hosted mode, entrypoint, composition,
working directory and the environment snapshot are preserved. Worker changes to
globals or environment do not change the caller. This is memory-lifetime isolation,
not a sandbox for untrusted application source or permission to perform effects.

The CLI's preliminary profile dispatch uses this same trusted isolated
selection instead of compiling operators to read an emitted plan catalog. It
passes the exact entrypoint/composition, selected profile, authored instance
spec and operation-host configuration snapshot. Failed discovery, an absent or
mismatched selected plan, and ambiguous hostless families fail before lifecycle
dispatch; there is no stored-plan or in-process fallback. This retains the
transitional host/family dispatch rule, not a new target selector. The final
production compilation, canonical plan validation, retained migration and
provider effect admission still run in their existing owning path. A discovery
result alone is not deployment authority or a full-plan qualification.

The emitted worker belongs to the same compiler package. Build packages before
running source tests that exercise worker discovery; no alternate TypeScript loader
or installed-package patch is used. The protocol transfers metadata only. Failure,
worker exit and execution timeout fail discovery; there is no in-process fallback.
Discovery and deployment-runtime bundling share the same Node package boundary:
framework and provider-author packages enter one instrumented framework instance,
while unrelated vendor packages are imported from their resolved installed file.
This preserves Node entrypoint selection and package-relative UMD/CommonJS
requires instead of relocating them into a temporary bundle. It does not select
a browser entrypoint, patch the vendor package, or externalize application
callbacks away from their capture context.
Node built-ins (bare or `node:`-prefixed), aliases to them, explicit externals
and virtual resolver namespaces retain their resolved identity. Only actual
filesystem package modules are converted to anchored file URLs.
The default worker execution timeout is 120 seconds; a positive integer up to
2,147,483,647 milliseconds (the Node timer limit) supplied as
`timeoutMs` overrides it for isolated calls. Native admission currently uses
the default. The timeout diagnostic records the last request-bound Worker step
observed by the caller, including bundling, evaluation, and reply. The step is
progress evidence rather than an exception stack or exclusive phase timing.
Termination is awaited before removing the worker-owned temporary tree,
including on failure. `ARCHIMANCY_KEEP_TMP=1` retains
that tree for explicit debugging. Concurrent discoveries use unique directories.

Published callback discovery reads the installed package's compiled JavaScript.
The publish build records a hash-only receipt over each package's source tree,
manifest, complete local or package-resolved compiler-config `extends` chain and
emitted `dist` tree. The shared prepack hook rejects
missing or stale receipts, including an ignored `dist` directory left by an older
source revision. This keeps maintained lexical dependency declarations aligned
with the packed callback while avoiding embedded TypeScript source. Runtime
closure extraction still emits only statically proven imports and declarations;
mutable factory parameters, dynamic members and unresolved identifiers continue
to fail closed.

Graph equivalence, fresh edits, caller state isolation, errors, timeout and cleanup
have owner regressions. Exact packed application startup and memory behavior remain
downstream qualification requirements; unit checks alone cannot prove readiness.

Deployment graph and authority-plan validation use portable SHA-256 with one
padded byte buffer, avoiding a growing JavaScript number array for large
artifacts. The encoding, canonical JSON and retained digests remain unchanged,
including the historical lone-surrogate encoding of the direct hash API.
Independent digest vectors and a constrained Node heap regression cover this
allocation boundary; they do not establish complete application planning or
runtime acceptance.

Generated operator dispatchers resolve runtime imports through the maintained
`generatedRuntimeNodePaths` contract. In a packed consumer this searches the
application's `node_modules` and the compiler package's own installed dependency
boundary, including Bun's isolated layout. Profile discovery therefore resolves
compiler-authored imports such as `@archimancy/sdk` and exported Archimancy runtime
subpaths without requiring the application to mirror the framework source tree.
The packed-consumer gate runs a canonical Starter plan so source-workspace hoisting
cannot hide this boundary.

Selected assembly discovery also restores the compiler-private profile grant in
the parent before exposing the owned worker result to Vite. The requested profile
must equal the genuine worker-selected plan, and every binding must have exactly
one graph provider with matching profile/configuration/implementation digests.
The same correspondence helper is used by physical execution issuance. Restoration
is confined to a current source-owner discovery generation; no caller graph,
stored JSON, private proof option or name-based profile inference is introduced.
Callback/private-runtime matching stays in the existing selected-branch checks.
Copied graphs still inherit no grant. This preserves hosted build metadata; it
does not transfer deployment authority or qualify provider effects.
