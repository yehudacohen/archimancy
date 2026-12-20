# Journey deadlines and owning completion

`runJourney` returns a bounded, versioned result snapshot. A deadline requests
cooperative cancellation and marks the run failed; it does not terminate a
JavaScript callback or establish that a resource has stopped. The additive
`execution` observation distinguishes a pending runner lifetime from a joined
one. Existing persisted results without this field remain readable.

Use `joinJourney` from `@archimancy/testing` with the **exact object** returned by
`runJourney` when the caller needs the original runner completion:

```ts
const observed = await runJourney(definition, adapter, options);
// A timeout can return execution.state === 'pending'. Preserve this object.
const completed = await joinJourney(observed);
// Inspect completed.status, cleanup and the provider's own close/absence proofs.
```

Repeated joins observe the same completion promise. They do not retry setup,
the handler, cleanup or finalization. A copied/deserialized result cannot join;
the process-local association is not serialized and confers no resource
permission. The first result stays an unchanged snapshot when a later joined
result becomes available. A timeout remains failure even if the callback later
finishes successfully.

The runner owns the complete promises returned by setup, fixture admission,
the handler and public context operations, including validation after an adapter
await. Escaped browser, assertion, identity HTTP and run-as callbacks use that
same lifetime. Cancellation rejects new effect dispatch. Already-running work
may still register a resource it actually created; the runner drains application
work to a fixed point and seals registration before taking the cleanup set.
Browser action rehydration is a separate dispatch and is withheld after
cancellation. Eager promises supplied to `expect` may have started outside the
runner; observing them cannot retroactively prevent their effects.

Cleanup runs once over the sealed dependency graph. A timed-out callback stays
owned until its actual promise settles, so retries and dependent teardown cannot
overlap it. Unknown absence keeps dependencies blocked. A pending snapshot may
include a failed cleanup observation saying the original operation is still
pending; it is not a completed cleanup receipt. After application and cleanup
settlement, optional adapter finalization receives a fresh cooperative signal.
Its original promise is also joined, preserving its adapter receiver. Unsafe
late evidence is withheld without dropping the caller's completion handle.
Thrown-value projection also remains non-throwing across setup, handler, cleanup
and finalization. Issued journey error metadata is captured at construction;
other diagnostic messages use own string DATA only, never message accessors or
object coercion. Unreadable or noncoercible values receive a fixed public fallback
without skipping owned cleanup or losing the original completion handle.

`execution.state === 'joined'` means SDK-tracked JavaScript promises settled.
It does **not** establish process/group absence, lease release, provider teardown,
physical resource removal or settlement of adapter-internal background work.
A joined result with failed cleanup remains failed cleanup. The owner must use
the provider's maintained close and exact absence/lease protocol before releasing
resources or shared execution capacity.

A callback that ignores cancellation and never settles keeps `joinJourney`
pending. Detached timers or `.then()` continuations, external work not represented by returned promises,
and direct operations on escaped command handles are outside this runner's
join guarantee. An event-loop timer cannot bound synchronously blocked JavaScript.
No timeout or join authorizes force-kill, cleanup retries outside the runner,
provider replacement or authority bypass.

This source contract still requires ordinary regressions, exact package adoption
and downstream qualification. It is not a serving performance result.
