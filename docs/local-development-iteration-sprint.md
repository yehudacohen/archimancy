# Local development iteration sprint

The Local dev command starts, updates and stops the application through the
API-owned Alchemy lifecycle. The separate AWS-local target uses MiniStack.
See [Local application lifetime](local-application-lifetime-map.md).

## Artifact-only edits and structural edits

The Local `query-body` tier compares the discovered edit with the serving
graph and selected deployment. The serving issuer shares the fixed compiler child's
authored graph evaluation with emission. The child keeps its original exports
while the issuer selects targets. It re-proves the source bundle and resolver
before emitting and again before publication. A source reproof miss joins that
child and repeats discovery from the current source. The compiler uses the
esbuild input inventory to find the workers that consume an edited module. Changed callback bodies also
select their compiled consumers. A schema, grant, provider, credential, or
process topology change takes the full checked path, as does a source edit
whose closure cannot be proved. `updateObservation()` records the selected
route and the rule that required a full compile.

`Archimancy.Build` reconciles the selected artifact set. The parent checks the
emitted bytes and file table against the serving inventory. It takes the
unchanged declarations and launch identities from the persisted Ready root
and checks the selected processes' private inputs. Only the selected workers
need parser preflight and new executable-byte checks. A retained worker still
runs its launch checks before a later spawn.

The explicit query qualification caller uses a bounded esbuild context for a
single gateway. The owner retires contexts on eviction or close. Its retained
and edited source views check the resolver against the cold source. The
artifact inventory governs ordinary watcher edits.

## Syntax and byte reuse

Each isolated parser batch retains its original deadline and joined close.
Within one compiler lifetime, a joined parser batch can reuse a completed
syntax check for the same input. It still hashes the bytes and checks imports
from the actual module path.

The warm publisher looks up the existing on-disk object by its verified file
vector and entrypoint. A match avoids loading the staging bytes for another
publication. A pin reuses previously verified file digests for exact descriptor
matches. A changed descriptor requires a fresh hash. Unchanged siblings retain
their original placements.

Local startup and development edits share the persistent compiler build memo.
Eligible exact matches reuse the retained bytes. A miss builds the selected
worker before publication.

## Proofs on the warm edit path

The retained query linkage has additional proof rules. Cold Local start,
releases, packaging, publication and non-Local targets use the full proofs.

- One edit request proves the query selection and each output candidate once
  before its work and once after it. Checkpoints in between repeat only their
  in-memory checks. A change found by the final proof fails the request.
- The warm compiler unit compares the device, inode, size, mtime and ctime of
  every entry its last full installation walk observed. A missing, changed or
  unreadable entry falls back to the full walks.
- The discovery check reuses the last full resolver proof when the witnessed
  consumed inputs revalidate and each edited module is the exact candidate
  text with the baseline's dynamic module loads. Anything else, including a
  non-literal `import()` or `require`, runs both fresh builds.

## Worker member replacement

An eligible Local query gateway publishes a named entry for each direct
relational callback in one compiled module. A small launcher starts the
gateway. The named entries and the launcher use the same module and compiled
dependencies. This layout supports up to 256 callbacks under the existing
execution-file budget.

For a matching gateway build memo entry, a closed callback body can link into
the retained module without an SDK rebuild. Such a body can use its arguments
and compiler-injected database bindings. Other captures, private providers and
virtual SQL modules use the checked gateway build.

The worker snapshots the handler when it enters the admitted callback and
keeps that snapshot through async settlement. The same request context, model
resolver and authority reach the callback. The compiler binds the slot to the
original graph and selected worker provider.

Local command processors take a lease at transaction entry for a closed
mutation handler or a before-commit policy. A workflow worker takes a lease at
entry to an ordinary task attempt, and a typed HTTP worker at entry to a route
request. Each releases it after the attempt or request settles.

A before-commit policy, a task handler and a route handler are generated
callback factories. Their in-place replacement is the same factory with the
module's imports as named parameters: the worker supplies the values its own
module imported, and the factory re-declares the module's helpers and binds
the injected handles on every call. So an edit to the callback or to a helper
in its own module swaps in place. Adding, removing or changing an import, an
edit to an imported module, and durable signal handling replace the process.

Local development selects Biomancy by default, through `@archimancy/biomancy`:
`memberReplacement` is `@archimancy/biomancy/member-slot` (`localMemberSlotProvider`)
and `memberUpdate` is `@archimancy/biomancy/member-update` (`localMemberUpdate`).
Other deployment targets keep process replacement. A profile overrides the
default by naming its own `ApplicationMemberSlotProvider` export from an
installed dependency:

```ts
profile.defaults({
  memberReplacement: { specifier: '@example/worker/member-slot', export: 'memberSlotProvider' },
  memberUpdate: { specifier: '@example/worker/member-update', export: 'memberUpdateResource' },
});
```

A profile that names `memberReplacement` without `memberUpdate` gets its slots
but no in-place channel, so body edits replace the affected Alchemy process.
To opt out of in-place updates on Local, select
`profile.defaults({ memberReplacement: localProcessMemberReplacement })` from
`@archimancy/archimancy`; it cannot be combined with a `memberUpdate`.

The channel needs a monitored Node `.mjs` worker on a Node Local host, with
no qualification channel and no launch arguments besides the module. When the
default meets a worker that is not eligible (for example a Bun host), that
worker uses process replacement and the Local host logs
`[LOCAL_DEV_MEMBER_UPDATE] process replacement: <reason> (<workload>)`. A
profile that explicitly names a provider is refused with
`LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID` on such a worker instead.
With both references, the compiler selects Local development workers with
eligible members. `ApplicationProcess` opens a Local-only update channel on the
worker's existing inherited pipe. The worker host preload imports the
selected slot provider, constructs the member slots the generated program
registers, and runs `bindApplicationLocalMemberUpdateWorker`; the provider's
optional `receiveLocalCallback` loads and swaps a compiler-verified callback.
The generated member program holds only member definitions, so it stays
eligible for query-body refresh.

The `memberUpdate` export implements `ApplicationLocalMemberUpdateResourceProvider`
from `@archimancy/deployment-alchemy/local-postgres`. Its `provider(handles)`
layer joins the Local stack's providers; `handles.get(workerId)` returns the
live `ApplicationLocalMemberUpdateHandle`. The Local apply keeps the launch
configuration of a worker with verified offers and declares its updates with
`declare(id, update, { scope })`. The worker channel delivers those callbacks
serially. `ApplicationProcess` still checks the exact launch declaration.
The update carries a one-use reference; only the process owner resolves it to
the verified callback bytes. If the result is not `replaced` or `unchanged`,
the same reconcile applies the candidate, which replaces the process. A worker
that exited, changed or refused yields `restart-required`; a failed apply or a
lost lease fails the stack as before.

Providers check themselves with `applicationMemberSlotConformance` and
`applicationLocalCallbackConformance` from
`@archimancy/runtime/member-slot-conformance`, passing their test runner's
`describe` and `it`. `@archimancy/biomancy` runs both.

`@archimancy/biomancy` adapts the standalone Biomancy core
(`biomancy`), which has no Archimancy dependency. The adapter owns
the seam implementation, the named-binding callback convention (the detached
callback's default export is a factory called with the resolved bindings in
order) and the mapping of declines to `restart-required` with a short reason
that reaches the reply frame. Its worker entry imports neither Alchemy nor
Effect. The stack side declares Biomancy's `Biomancy.MemberUpdate` resource;
the type name is unchanged, so existing Local state rows stay valid.

## UI in front of a running application

A TanStack Start application can keep its Local application running and edit
its UI through Vite HMR. Start the application (`archimancy dev` or an
API-owned controller), then run `vite` with
`ARCHIMANCY_DEV_APPLICATION_ORIGIN=<the application's loopback origin>` (or
`archimancyStart({ developmentApplicationOrigin })`). Graph discovery still
builds the browser and server facades from the selected profile, without its
configuration values: the running application resolved them, and this server
never runs a handler, so a value it was not given becomes a type-valid
placeholder. The generated Nitro handler, read
middleware and request runtime use `createArchimancyForwardingGateway` from
`@archimancy/tanstack-start/server` instead of the embedded gateway: every
`/__archimancy/v1` request and authored HTTP route, from the browser or from SSR,
goes to the running application. `Origin`, `Referer` and redirect `Location`
headers are rewritten between the two loopback origins and cookies pass
through. Server, model and handler edits still converge through the
application's own update path; the Vite server never runs handlers itself.

## Acceptance

- On the neutral Local fixture, edit a query, a command handler and their
  shared helper through the polling watcher. Check the selected artifacts,
  sibling process identities, continuous successful HTTP responses and the
  full path for a schema change. The dev-host target is under 30 seconds from
  save to changed response with no HTTP 500s.
- Durable workflow edits require a drain or versioning contract for the full
  replaced execution unit. UI HMR and consumer acceptance have separate tests.
