# Vite Facade Bootstrap

The Archimancy Vite adapter discovers the selected application composition before
Vite resolves browser imports of the application entrypoint. A clean production
build therefore creates `.archimancy/application-facade.json` and the generated
gateway modules during its first `buildStart`; consumers do not need a prior
application check or a second build pass.

An entrypoint may extend and re-export another authored application module.
UI imports of that re-exported module use a source-derived facade partition:
only its original named exports that resolve to bindings published by the
selected entrypoint are forwarded. Aliases retain their source-module spelling.
A module does not receive all operations added by the extending entrypoint.
Unrelated application dependencies, arbitrary constants, namespace objects and
unpublished handles are not promoted into browser exports.
The adapter joins actual discovery-qualified handle kinds and semantic identities
to their emitted facade bindings before following source origins. Synthesized
model, object-store or query export spellings cannot promote a same-named
ordinary constant; an authored handle alias keeps its real facade target.

This follows static ESM named/star re-export and imported-binding relationships
through Vite's normal module resolver. Explicit exports shadow stars; ambiguous
star exports and unresolved relationships do not create facade bindings. The
source walk is limited to 128 modules, 32 levels, 1 MiB per module and 8 MiB total.
It parses metadata without evaluating modules or discovering a second graph.
Only authored workspace source modules participate. Browser dependency-zone,
selected profile, catalog identity and runtime admission checks remain intact.

Compiler-owned generated server callback factories retain ordinary helper
imports from the exact current generated module set. A filename prefix cannot
request that treatment. Each rebuild discards the old partitions and derives
them again from the newly selected graph; no consumer alias, generated-file
patch or additional assembly-policy selector is required.

For a selected profile, `archimancyVite({ profile, configuration })` forwards the
explicit non-secret string map to the existing isolated compiler discovery.
`archimancyStart` inherits this option. The map materializes authored `config.env`
bindings; it does not select providers or replace Secret references. Supply only
the selected bindings' configuration inputs. Missing required inputs fail during
discovery, and the adapter does not substitute ambient environment values.

For a hosted composition, one public `runtimeOnly` gateway is the application
host boundary. Entrypoint-exported operations that have no gateway assignment
are attached to that host. Operations already assigned to an internal callback
receiver stay internal, even when their handles are re-exported from the
entrypoint. Authored generated or deployed public gateways remain authoritative,
including their command set: model exports do not add the full application's
command catalog to an authored query-only gateway. Commands are attached to
that boundary only when directly exported or already authored there.
Every published query or command consequently has exactly one gateway owner;
callback-owned queries remain private even when an entrypoint re-exports their
operation name.

Each build start performs fresh isolated discovery. Before discovery, the
adapter removes production browser/server artifact manifests, while retaining
the previous facade and owned generated snapshot until the replacement has
been discovered and written. It refuses a generated path that already belongs
to a consumer, and it does not remove files in `.archimancy/generated` that are
absent from `archimancy-vite-files.json`. Generated sources, ownership metadata,
facade metadata, and web artifact manifests use same-directory temporary files
followed by atomic rename. A failed discovery therefore cannot replace or
delete consumer data or partially erase the prior generated snapshot.

Development configuration performs the first discovery early enough for the
listener to load all generated sibling modules. Its first `buildStart` waits
for that prerequisite and then rediscovers, so a source revision written after
`configResolved` is observed before the first build; later watch builds use the
same path.
