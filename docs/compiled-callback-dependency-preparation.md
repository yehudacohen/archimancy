# Callback dependencies in discovery and in compiled runtimes

Discovery evaluates the application from its authoring tree. Each registered
callback is serialized with its source text, its location and, when it closes
over module-scope names, the dependency declarations the resolver reads from
the callback's module. The dependency record carries an internal
`preparationKey` (a SHA256 over the exact resolution tuple: path, module text
hash, handler text, unsupported identifier order, binding-name order,
provider-node-id order and host transform identity) and the ordered
`preparationInput`. Both are syntax provenance, never authority. The compiler
turns admitted callbacks into generated factories; a selected record can be
independently re-proven through the original resolver
(`verifyApplicationCallbackDependencyPreparation`), and a warm body edit is
inspected with `inspectApplicationCallbackDependencyPreparation`.

## Compiled runtimes never resolve from source

A generated worker imports the application modules its handlers use, so its
bundle repeats registrations while those modules evaluate: provider runtimes,
model hooks, views, routes, including ones that worker never runs (an
implementation only an unselected profile provides, models of other workers).
Those registrations are inert there. The worker runs admitted callbacks through
their generated factories, and its authority comes from the compiled graph.

The compiler therefore marks every runtime bundle it emits, whatever its kind
(HTTP server, command or stream processor, feed worker, schedule control,
workflow worker, job, agent, MCP server, lakehouse publisher, application host):
whenever an emitter passes its runtime graph to the handler-source metadata
plugin, the plugin replaces the exact framework module
`application-compiled-runtime` with `applicationCompiledRuntime = true`.
Discovery and source-run processes keep `false`. In a compiled runtime callback
serialization keeps source text and location but resolves no dependencies and
reads no authoring file; the closure refusals that belong to discovery do not
run there, because the compiler already admitted every closure. A packed worker
runs on another host or in a container image where the authoring tree does not
exist, so it must never read one.

This replaces the earlier lookup-only replay table, which carried resolved
records only for the selected graph's query, route and provider callbacks:
registrations outside that set still read the authoring file and failed with
ENOENT in a packed worker.

The neutral regression
(`packages/compiler/test/compiled-runtime-without-authoring-tree.vertical.test.ts`)
compiles a fixture whose every handler imports the module that registers an
unselected provider runtime and a model hook, packs each worker kind as its
container image does, parks the authoring tree and starts each worker from a
clean directory. Every worker must report `main-module-entered` and read nothing
from the tree. Without the marker, the HTTP server, command and stream
processors, feed worker and workflow worker each fail reading the tree.

## Identity callback metadata at deployment lowering

The captured callback dependency contract also carries the optional internal
`preparationKey` and `preparationInput` fields. Deployment lowering accepts this
existing producer shape, including legacy captures without either field. The
input preserves ordered, unique binding names and provider node IDs. Present
metadata must be enumerable own DATA, with a lower-case 64-hex key and dense
nonempty-string input arrays; accessors and unknown fields refuse.

The complete captured callback content still contributes to its digest. This
structural check and digest are not callback-origin or binding authority. The
selected graph must correspond to the original capture, and the compiler still
independently re-proves dependency Source and resolver inputs before replay.
No callback, identity operation or provider is invoked by this validation.

This correction is Source-only and its focused regression additions are
authored but not yet executed. It does not qualify an installed consumer,
application readiness or serving performance.

Qualification update: 11 real serializer/resolver, nominal-origin and invalid
metadata controls passed. The only later runtime test change was in decoded
legacy-DATA fixture construction; that changed case passed separately with
10 unchanged cases deliberately skipped, followed by zero errors in the two
selected semantic roots. Earlier failed fixture and type-check runs remain
preserved. These are bounded CPU/static Source checks, with tiny neutral
temporary Source files and normal operator tooling. Normal build, packaging,
installed adoption and application readiness remain unqualified. The preceding
authored-UNRUN statement records the original source-candidate observation.

## Portable DTO validation and Node Source reproof are distinct

Deployment lowering checks the structural shape and complete content stamp of
ordinary serialized callback DTOs. It retains the portable canonical-JSON
reflection contract. It is not a hostile-JavaScript membrane and does not
promise to detect arbitrary Proxy objects before reflection: portable
JavaScript has no equivalent of Node's `types.isProxy`. Ordinary own accessor
and hidden-field refusal in this metadata schema does not imply such a
guarantee. No Node import, hidden platform lookup or caller-supplied checker
is introduced into the portable lowerer.

The existing Node Source resolver has a different responsibility. It uses its
native Proxy detector before copying preparation inputs and before Source
reproof; these inputs still cannot grant origin or selected bindings. New
causal controls cover Proxy containers, both arrays and revocation, with zero
trap callbacks or Source-file getter reads. Existing revoked-array detection
can throw a native TypeError before extraction; this is a closed refusal, not
a normalized unresolved outcome. Those controls are authored but not yet run.

Neither portable shape checks nor content digests supply execution authority.
Original selected-graph correspondence and actual Node Source reproof remain
required and unchanged. Manually supplied active JavaScript objects are not
made safe merely by satisfying a DTO shape or recomputing its content stamp.

The added Node-owner characterization subsequently passed as one focused CPU
case with 11 unchanged cases deliberately skipped; both selected semantic roots
also passed. No Proxy trap or Source-file getter ran. This is an observation of
the existing Node boundary, including its closed revoked-array TypeError, not a
new portable guarantee or a prerequisite on the already accepted functional
metadata correction. Its authored-UNRUN text above preserves commit-time status.
