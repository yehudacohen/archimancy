# Native listener host exclusions

Source candidate: focused standard tests and compiler/server filtered types
passed; exact normal artifacts and real application adoption remain unqualified.
This is not an installed override.

The existing API-owned controller accepts the optional host-only
`localRuntimeListenerHostPolicy` alongside its compiler/preflight/retention host
policies:

```ts
const controller = await openApiLocalNativeOperationController({
  ...ownedOptions,
  localRuntimeListenerHostPolicy: { excludedPorts: [28080] },
});
```

The operator selects known unavailable or administratively excluded host TCP
ports. This is not a per-processor port API, partial workload map, provider,
second assembly selector, graph/HTTP field or environment variable. Profiles
still select the provider assembly. Nothing probes, binds, stops, adopts or
reserves a listener through this policy.

The controller snapshots and validates the complete own-DATA policy before its
first private write. The issuer captures it again. The only field is
`excludedPorts`, a dense, unique array of at most 256 integer ports 1..65535.
Unknown fields, accessors, proxies, malformed values, duplicates and excess
capacity refuse; callers cannot mutate the captured sorted/frozen vector.
Omission or an empty array preserves the original placement and identity keys.

The owning compiler unions these exclusions with **all existing concrete
provider reserved ports**. Its existing deterministic allocator retains its
artifact ordering, preferred logical ports, bounded linear probing and shared
process/framework scope. Logical artifact readiness ports are unchanged. The
complete unique physical mapping still comes only from the compiler/lowerer;
the caller never supplies or replaces that map.

For a new operation, the issuer allocates managed Ory ports in 9000–11999,
JetStream ports in 24000–25999, and object storage ports in 30000–32767. It
uses the next deterministic candidate when a port is held or excluded and
keeps selected providers on distinct ports. The chosen port enters the
provider contribution, runtime endpoint and physical declaration digest.

An existing operation reuses the provider ports in its authority record across
source reissues and supported reopens, including allocations above these ranges.
A foreign listener holding a recorded port causes a refusal. A new operation
allocates from the current ranges.

A nonempty normalized policy participates in the issuer compilation cache key,
compiler retention key and selection cohort identity, including when an excluded
port does not affect this graph. Existing workload/configuration digests retain
the actual resulting listener assignments. Warm reuse holds the same issued
lowering/ports and captured immutable policy; it does not reallocate from live
occupancy. Changing a policy requires a new owner selection and the normal
retained-state/currentness contract, not mutation of a live controller.

Passing an exclusion list grants no physical absence or freshness. The original
complete `createLocalNativeFreshObserver` still checks **every** selected
listener under the original operation claim immediately before activation.
Unknown/new collisions remain a refusal. There is no dynamic scan/bind fallback,
post-admission reselection or permission to stop a foreign listener. Retained
recovery and actual lifecycle ownership remain in their existing owners.

This corrects a supported-selection gap for compiler-assigned processor and
framework listeners. Changing the separate managed application-host port would
not generally move one of those listeners. The earlier host-only negative-check
draft is preserved as superseded Source and is not part of this implementation.
This policy does not itself make an unknown conflict fail earlier or establish
the cause of a historical compilation delay.

Nineteen direct pure policy controls passed. The ten ordinary policy,
allocator-union, constructor-before-write and captured-alias tests passed,
along with compiler and server filtered typechecks.
No application, listener, provider, build, pack, install, warm edit or serving
performance is qualified by this Source checkpoint.

## Automatic CLI route (Source descendant)

The maintained `dev` command's Local route owns one API controller. Its polling
watcher calls that controller's public `updateApplication()`; the watcher never
selects a second supervisor graph or directly reloads processes. The Source
descendant accepts the same negative host policy through repeatable flags:

```sh
archimancy dev src/application.ts --target local --profile local \
  --dev-tier query-body --exclude-native-port 28080
```

Only decimal ports 1..65535 are accepted, with at most 256 unique entries. The
CLI uses the shared API policy resolver and captures the sorted frozen vector
before asynchronous setup. Nonlocal, login, status, reset and legacy transition
modes refuse the option. Omission preserves the existing controller call. No
graph setting, configuration file or ambient environment override is added.

`query-body` is the existing experimental HTTP/query tier; workflow edits still
take the normal full-update path. This flag grants no UI HMR path or workflow
latency guarantee. The watcher uses its existing 250 ms polling, write stability
and debounce policy. Automatic save-to-response includes that detection cost;
explicit `updateApplication()` timing does not.

The CLI creates its controller and starts its own lifetime; it does not attach
to an independently opened controller. A separately authored manual smoke must
close through its original boundary before a fresh automatic CLI lifetime is
started. No live session adoption, preserved warm cache or existing API token is
implied. Initial compile/startup/priming must be reported separately from later
automatic saves. The known-port policy still cannot guarantee replacement-port
absence; the original complete late freshness check remains mandatory.

### Existing API owner and the public detector (Source descendant)

The Source descendant also exports the SAME maintained
`startLocalDevelopmentWatcher` and `LocalDevelopmentWatcherOptions` from the
existing `@archimancy/cli` root. Its implementation was moved into a focused module;
it is not a second watcher algorithm. It opens no detector at import time,
compiles no graph and creates no controller, provider or application lifetime.

An existing driver may open its own public API controller with the exclusion
policy and experimental query-body options, reach actual Ready, and then use
this detector with `rebuild: () => controller.updateApplication()`. It waits for
the returned watcher's normal `ready` event before performing measured saves.
This avoids full `dev`'s preliminary build when the driver already owns the API
lifetime. It does not adopt another controller or reuse a closed lifetime.
In particular, an already-running manual attempt keeps its authored close.

The caller supplies and retains the owning abort signal and must handle update
failures. Detector close retires queued delivery and joins its transport once;
an accepted update stays owned by the API and must be joined through that
original controller's shutdown. For a bounded qualification attempt, abort on
the first unexpected failure rather than treating later edits as a retry. File
events and paths are hints, never byte/currentness or execution authority.

This root export requires a new normal CLI artifact before consumer use. The
retained historical CLI does not gain it from a compiler/server replacement.
Current Source export/lifetime controls are authored but unrun; no actual
automatic serving result, UI HMR or workflow SLI follows from the export.

Twenty-one tiny direct controls passed for the two fixed first-party pure
policy/parser bodies, including limits, duplicates, malformed decimal values
and immutable capture. This did not load the whole CLI, watcher or controller.
Later inert API-route, watcher and admission fixtures passed, while two public
CLI suites failed to load declared workspace dependencies. The related Source
alias correction is prepared; whole-CLI qualification and semantic CLI types
remain pending. No normal CLI artifact or installed automatic journey is
qualified. The prior two-package normal artifact is immutable and does not
contain this CLI change.

The same detector is also declared at the focused public entry
`@archimancy/cli/local-development-watcher`. It exports only
`startLocalDevelopmentWatcher` and `LocalDevelopmentWatcherOptions`, without
loading command routing or its optional builder/profile imports. This is the
same implementation and lifecycle contract as the root export. It requires
a newly built, normally adopted CLI package; retained CLI archives do not gain
the entry from new compiler/server packages. Source declaration and an authored
import-isolation control are not installed or automatic-serving qualification.
