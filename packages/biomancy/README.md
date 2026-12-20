# @archimancy/biomancy

In-place member replacement for Archimancy Local development workers, built on
the standalone Biomancy core (`biomancy`). The dependency direction
is Biomancy core, then this adapter, then Archimancy. The core has no Archimancy
dependency.

Local development selects this package by default. Other deployment targets
keep process replacement. On a worker that cannot take the Local update
channel (for example under a Bun host) the default falls back to process
replacement and logs the reason. `localProcessMemberReplacement` from
`@archimancy/archimancy` opts a Local profile out. A profile can also name a
provider explicitly, which is refused on an ineligible worker:

```ts
profile.defaults({
  memberReplacement: { specifier: '@archimancy/biomancy/member-slot', export: 'localMemberSlotProvider' },
  memberUpdate: { specifier: '@archimancy/biomancy/member-update', export: 'localMemberUpdate' },
});
```

## Entry points

- `@archimancy/biomancy/member-slot` exports `localMemberSlotProvider`, an
  `ApplicationMemberSlotProvider`, and `createLocalMemberSlotProvider<Closure>()`
  for a specifically typed closure. The Local worker host preload imports it,
  so it imports neither Alchemy nor Effect.
  - `create` returns one Biomancy slot per member.
  - `receiveLocalCallback` installs a callback the owned Local channel
    delivered. The callback is an import-free module whose default export is a
    factory; it is called with the member's resolved bindings in parameter
    order. For a query body the bindings are the body's free names; for a
    generated callback factory (a route handler, a task handler or a
    before-commit policy) they are its module's imports, and the factory
    returns the replacement factory.
  - It never throws. A stale generation, another compiler envelope, a factory
    that is not a function, too few bindings, a factory that does not return a
    function or a load error returns `stale` or `restart-required` with a short
    `detail`, which reaches the reply frame's `reason`. The current handler
    keeps serving and the channel stays open.
- `@archimancy/biomancy/member-update` exports `localMemberUpdate`, an
  `ApplicationLocalMemberUpdateResourceProvider`.
  - `provider(handles)` joins the Local stack's providers.
  - `declare(id, update, { scope })` declares Biomancy's `Biomancy.MemberUpdate`
    resource in that apply and scope, and records the installed generation.
  - Ordinary outcomes are output, never errors. A missing, busy or replaced
    handle, or a mismatched acknowledgement, is `restart-required` with a
    `detail`. Only invalid properties, interruption, scope closure and a
    rejected delivery (lease loss) fail the apply.
  - The resource type is the core's `Biomancy.MemberUpdate`, unchanged, so
    existing Local state rows stay valid.

## Tests

`packages/biomancy/test` runs Archimancy's member-slot and Local-callback
conformance suites against the provider. It also drives named-binding
callbacks through the real fd 3 worker channel in a plain Node worker,
declares the resource in a configured Local Alchemy stack, and checks that
the worker entry bundles without Alchemy or Effect.
