# HTTP callbacks installed by factories

HTTP route factories may close over JSON-valued parameters while calling private
module helpers. For example, one factory may create `start` and `pause` routes,
with an authorization predicate that checks both the current operator and the
route's configured action.

Discovery records enclosing parameter accessors at each HTTP callback registration.
Serialization snapshots only the referenced values using the maintained strict
canonical JSON implementation. It binds those values inside the callback scope,
then resolves module helpers/imports through the existing dependency resolver.
Two factory invocations retain distinct parameter values. A module helper's
same-named module variable remains independent of the factory parameter.

Object-method declarations are distinguished from control-flow blocks with the
explicit Acorn 8.15.0 parser dependency. In particular, a braced `if`, `while` or
`switch` does not declare the identifiers in its condition as method parameters.
Actual keyword-named object methods and destructured parameters remain supported.
The existing TypeScript erasure path handles authored type syntax before parsing.
This repair qualifies method recognition; it does not claim a new complete lexical
scope analyzer. Generated factory-handler execution and downstream retained-operation
qualification remain required in addition to syntax-level tests.

Captured values are deployment configuration snapshots, not mutable shared state.
Unused parameters are not serialized. Non-JSON values must use the existing
framework/provider binding mechanisms or module-local helper declarations; they
are not serialized as object instances or silently converted with lossy JSON.
Runtime identities, credentials and authorization grants belong at their maintained
runtime boundaries, not in a captured configuration value.

HTTP authorization callbacks have no later binding pass. An unresolved dependency
therefore fails compilation rather than producing a policy that throws when a
customer submits a request. This does not relax either application policy or the
canonical current-principal authorization check.

The source regression executes distinct factory authorizers and handlers with
positive, wrong-action, missing-role and module-shadowing cases. The emission
regression compiles a real application and executes its generated authorizers.
Actual deployed request, authority/revocation and workflow completion remain
separate downstream qualification obligations.

## Private provider constructors in reusable packages

Discovery and emitted HTTP, reactive and workflow bundles preserve authored
`construct` and `validate` provenance for genuine non-type named imports of
`defineApplicationProviderRuntime` from `@archimancy/archimancy`. Outside the
application package, this mode leaves ordinary HTTP/workflow callbacks, token
guards and helper dependency-graph metadata untouched. Eligibility depends on
the import shape within trusted source paths, not a package-name convention.

The path gate admits workspace files, `@archimancy/*` dependencies and any
installed package that declares `@archimancy/archimancy` or `@archimancy/core` in
`dependencies` or `peerDependencies`. That is the same declaration that bundles
a package into the application's framework instance instead of loading it as an
external, so a package's code is bundled as authoring code exactly when its
callbacks are compiled. Linked workspace packages resolve to their real
workspace paths; their unminified TypeScript-emitted JavaScript remains eligible
authored module source. An installed package that does not declare the
authoring API (a `devDependencies` entry does not count) is never parsed or
rewritten. Already-minified dependency output
without authored provenance is not a substitute for authored source. Inspect
the actual bundle input paths when diagnosing a repeated constructor refusal.
No minifier-name guessing or caller-provided provenance is accepted.

Type-only registrar imports are not value registrations in any instrumentation
mode, including the pre-existing maintained-package mode.
