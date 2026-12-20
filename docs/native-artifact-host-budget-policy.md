# Native artifact budget: host trust boundary

The API host owns generated-artifact admission. Application graphs, HTTP inputs,
provider quotas and consumer preferences do not choose this policy. The same
contract applies to any application domain.

Two values have different roles:

- `retainedOutputBudgetHostPolicy.maximumBytes` is an explicit operator grant.
- `retainedOutputBudgetBytes` is the requested per-compile logical output budget,
  which must fit that captured grant.

The default host grant remains 2 GiB as a historical compatibility default.
Its value originated in an early intake request; it has no independent capacity
or performance derivation and is not a permanent application contract. The owner
may change this default through a documented release. It provides a finite guard
on one inventory, rather than a claim that any particular graph fits. The
default requested budget stays 700 MiB. A host with less available disk may grant
a smaller maximum and request a budget within it; a host supporting larger
inventories may grant more. Operators choose using their disk availability,
measured generated inventory and campaign limits, without changing framework
source or application semantics:

```ts
const controller = await openApiLocalNativeOperationController({
  ...hostCoordinates,
  retainedOutputBudgetHostPolicy: { maximumBytes: hostMaximumBytes },
  retainedOutputBudgetBytes: compileBudgetBytes,
});
```

The host maximum and requested budget must be finite nonnegative safe-integer
byte counts. They are validated before state/private-root I/O. Only one
own enumerable data property supplies the maximum; getters and extra fields
refuse. The policy is copied/frozen at opening, and direct issuer construction
captures its resolved budget synchronously. Later mutation cannot enlarge or
shrink an existing admission boundary. If a host grants 512 MiB and omits the
requested budget, the unchanged 700 MiB default exceeds the grant and opening
refuses. Set an explicit budget no larger than that host maximum. Zero remains
an explicit diagnostic control that refuses any nonempty inventory.

The privileged constructor is the trust boundary: a host granting a large
ceiling assumes responsibility for its disk availability and campaign limits.
There is no graph/HTTP field or environment fallback granting a larger ceiling.
The legacy MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES export names the
DEFAULT policy maximum; it is deprecated as a universal ceiling. Use
DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY or an explicit host policy.

The compiler measures logical bytes itself after packing. The captured actual
budget remains part of compiler/cache/runtime generation identity; policy does
not replace measurement, authorize partial output, remove state or relax
provider/migration authority. `archimancy dev --retained-output-budget-bytes`
validates its requested budget against the default Local host policy and passes
the same request to the initial build and the native controller.

This is not a physical disk or memory quota. D2 keeps three completed disposable
runs in its named categories, while protected/active API generations have their
own custody. Consequently neither 2 GiB nor three times that value is a total
history/storage guarantee. Retained service data backing is an independent
provider contract. A bigger graph still needs measured admission and runtime
qualification on its selected host.
