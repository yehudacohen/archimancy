# Outer application build resource

`Archimancy.Build` is the internal Alchemy resource for compilation. The build
graph holds compiler output references. The application deployment graph owns
processes and providers. The resource properties contain the entrypoint,
composition and profile. Alchemy state stores opaque baseline and artifact
references. Source bodies, configuration and authority stay with the compiler.

## Local development integration

The Local query-body tier reconciles `Archimancy.Build` before warm emission.
The compiler passes the selected workers and the digests of their module
inputs and changed callbacks. The reconcile emits that artifact set. Its
Alchemy state uses a compile-only stage under the Local application's
operational lease and records the published references. The compiler records
eligible member entries by ID and named export with their module path and
byte digest. Warm emission uses the startup memo when its input and resolver
witnesses close. A miss runs the selected emitter.

Unchanged processes retain their existing outputs and declarations when the
issued workload matches the persisted Ready fingerprint. The changed workers
receive parser and executable checks. Delivery selects the worker's member
update provider when it has verified offers for all changed callbacks.
Other changed workers restart through the application owner. Untracked inputs
and structural edits use the full checked path.

Full Local admission and reopen use the same private compiler memo for
eligible HTTP artifacts, query and reactive gateways, command processors,
workflow workers and job controllers with an installed compiler toolchain. The memo binds
the generated inputs, observed files, resolver results, compiler unit and
runtime envelope to the artifact bytes. A missing or changed record builds
the target through the maintained emitter. Stateful virtual modules and
unclosed private provider inputs use the checked build path.

Prepared Local updates run fresh graph and provider admission through the
serving controller. The held compiler memo can reuse an eligible artifact in a
separately installed workspace after checking consumed files and replaying
resolution there. A dependency-only manifest edit is checked by its resolved
packages, with exact manifest bytes required when application code imports the
manifest. The compiler observation reports the individual build hits and misses.

Exact generation hits in the same issuer recheck current bytes and reuse parser
results for artifacts with a closed launch proof. Artifacts with mutable
resolution pass through preflight. The compiler memo holds the consumed inputs
with the bundle bytes. Alchemy stores their fingerprint alongside the runtime
publication reference when a complete record exists.

Standard Local admission also shares a disposable compiled-generation cache
between issuers. It lives under the user cache directory at
`archimancy/local/generations`, in a private directory, and keeps up to six
generations within 4 GiB. A hit rechecks discovery source and supplier bytes,
copies the generation to the new run, verifies the copy, and lowers fresh
workloads. The ordinary parser and launch checks apply. Retained warm-edit
admission uses its existing joined-writer path.

The admission observation reports reuse, misses and refusals. Inspect it with
`archimancy explain local-compile --out-dir <admission-observation-directory>`.
An unavailable, changed, corrupt or nondeterministic cache entry falls back
to compilation. The cache can be deleted independently of Local app state.

Use `archimancy dev --admit-only --profile <profile>` or `archimancy plan --admit-only
--profile <profile>` to check Local source before adopting a package family.
Both commands run the same Local compiler
admission as a start, using a new private state root. It supplies
type-appropriate placeholders for declared configuration, leaves protected
credentials pending, and ignores conventional prebuilt web manifests in the
checkout.

The one-line JSON output includes the admission phase, cache decisions and any
typed refusal details. Exit 0 prints `{"ok":true,"phase":"ready",...}`: the
source compiled and a start would be admitted. Exit 1 means admission or
retirement was refused, with the refusal `code`. Exit 2 means the command
options were invalid.

## Declared Local web builds

Declare the package script and its source inputs in the application's existing
`package.json` Archimancy metadata.

```json
{
  "archimancy": {
    "builds": {
      "web": {
        "script": "build:web",
        "profiles": ["local"],
        "inputs": ["src", "vite.config.ts", "index.html"],
        "configuration": ["PUBLIC_API_ORIGIN"]
      }
    }
  }
}
```

The Local compiler runs the declared step for selected profiles before
capturing the application host. Omitting `profiles` selects all Local profiles.
The Vite and TanStack adapters publish into its private stage. The
manifest and each emitted artifact are verified before use. The cache also
checks the script, declared inputs, installed compiler family, nearest Bun
lock, Bun executable and selected profile and public configuration. Reads and
retirement share the existing Local generation cache and storage budget.

`archimancy explain local-compile` reports the web build decision alongside the
generation cache decision. List the public configuration the script consumes,
including values that the compiled web server uses. `--admit-only` compiles the
source graph with typed preview values and skips web publications. The Local
issuer supplies protected credential bindings at start.

For a declared Local publication with a profile role bootstrap, the web bundle
records the selected declaration and profile digest. The Local launcher reads
the manifest emitted for its exact generation and verifies its byte digest before
importing the web server. A missing or mismatched binding refuses startup with
`LOCAL_WEB_AUTHORITY_BINDING_INVALID`. Leave configuration used solely by the
bootstrap identity out of the web build declaration.
