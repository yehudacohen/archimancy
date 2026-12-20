# Test Taxonomy

`ai-provider-configuration.vertical.test.ts` checks typed AI configuration through profile planning, declared-source-only resolution, unchanged plan provenance and invalid/missing source rejection. Its provider-author wrapper does not qualify automatic constructor metadata or live inference.

Generated agent installation tests execute emitted profile/provider bootstrap with omitted and explicit optional keys, preserve false, and require a spec only for schema references. Shared materialization tests also cover interpolation rejection; actual agent readiness remains a separate installed-runtime proof.

Local port reservation tests also require default allocations in 20000–29999 and
explicit failure when a bounded range is exhausted, without disturbing the owner.
A bounded internal test range makes exhaustion reproducible without opening ten
thousand listeners. Existing retained mappings remain independent of the default.

`packages/deployment-alchemy/test/jetstream-stream.vertical.test.ts` covers the
selected-plan-owned stream resource separately from the injected NATS server. It
checks legacy external ownership, exact Alchemy contribution/physical claims,
compiler-issued graph/profile/requirements admission, forged or stale selection
refusal, typed physical connection and Secret/key rebinding, concrete create-race
convergence, retained-state-only adoption, same-name replacement refusal,
management denial propagation, and deletion that preserves foreign streams. The
existing live local JetStream fixture covers the unchanged legacy supervisor-owned
local route; it is not evidence for the injected-server Alchemy path. An exact
packed-artifact consumer restart and cleanup campaign remains required before
physical qualification.

`local-docker-start.vertical.test.ts` verifies same-container bind retries only
while Docker reports a created container with no entrypoint execution. Executed,
unrelated and deadline-exhausted failures are not retried. A real Docker-side
blocker is required separately to qualify the daemon namespace boundary.

`packages/cli/test/local-port-reservations.vertical.test.ts` uses real loopback
listeners to test contention, retained mappings, endpoint/port agreement, sequential
startup and reload, and failure cleanup. Native Docker handoff is a separate opt-in
qualification; these default tests do not replace it.

`packages/cli/test/local-command.vertical.test.ts` runs actual child processes
that echo fixture secrets from arguments and stdin. Failure messages retain only
structural exit/signal information; spawn failures do not expose paths or argument
properties. Successful and explicitly ignored-failure stdout remain driver output.

The HTTP compiler suite runs through `node scripts/run-http-compiler-tests.mjs`
inside `test:implemented`. Its seven cases use disjoint 5+1+1 fresh-process groups;
report checks reject missing, duplicated or newly unassigned cases. This avoids
retaining every generated ESM graph in one worker. Build packages first when
changing discovery workers. A crashed aggregate is not a passing suite.

The existing reactive compiler runner also covers the selected native-model
suite, one full compilation per fresh process. `test:implemented` excludes this
file from the ordinary shards and executes it through that bounded runner.
For a focused run use
`node scripts/run-reactive-compiler-tests.mjs packages/compiler/test/selected-assembly-native-model.vertical.test.ts`.
The default invocation retains every reactive and selected-model case. Managed
and external public GET compilation, cross-namespace Secret denial and
multi-database migration prerequisites are compilation evidence; they do not
prove selected PostgreSQL reads, authenticated runtime or process replacement.

The local supervisor planner tests verify task object bucket/prefix/endpoint and
credential ownership, absence from unrelated hosts, and fail-closed handling of
multiple storage credential authorities. Actual object round trips remain a
separate runtime/provider acceptance check.

HTTP authoring and reactive compiler tests cover native GET aliases, mutation/path
rejection, preserved query authority, generated route bindings and conflicting paths.
The original query operation remains the authority; no duplicate HTTP operation is
created. These source tests complement the query gateway loopback transport test.

`packages/archimancy/test/query-gateway.vertical.test.ts` includes an ephemeral loopback
HTTP GET test using controlled identity/snapshot fixtures. It proves transport dispatch,
query authorization and input rejection, not production identity or live database RLS.

Local workflow wiring regressions span the runtime-artifact validator, CLI bundle
reader, local supervisor plan and generated workflow source. They check caller
ownership, credential isolation, allocated endpoints and target-specific authority.
Run the local coordination HTTP tests alongside them. These checks do not replace
an actual generated workflow execution and uncertain-start recovery campaign.

`packages/server/test/local-coordination.vertical.test.ts` exercises lease
transport over real loopback HTTP, restart recovery, competing replacements,
delayed cleanup and exact caller credential authentication. This is a runtime
adapter proof; generated workflow create/observe/cancel acceptance remains separate.

`packages/server/test/local-resource.vertical.test.ts` covers local authority
version conflicts, delayed deletion after recreation, retained reload, failed
persistence/retry, and HTTP precondition propagation. Run it alongside
`local-operator-runtime.vertical.test.ts` when changing local resource storage.

Tests are named by intent so normal local runs, roadmap checks, and cluster checks stay separate.

Journey `context.step()` enters a new callback only while its run is active.
Cancellation before the step or between queuing and callback entry produces the
existing failed-step/deadline diagnostic without invoking the callback. A callback
that already entered is not interrupted, and committed effects are not rolled
back. `packages/testing/test/journey.vertical.test.ts` covers both cancellation
interleavings and the active-run control through the public Journey SDK.

- `*.character.test.ts`: executable roadmap promises. These are intentionally allowed to fail until implementation catches up.
- `*.vertical.test.ts`: passing in-process product slices that cross package boundaries without a Kubernetes cluster.
- `*.proxy.test.ts`: passing focused proxy semantics tests.
- `*.e2e.test.ts`: opt-in local Kubernetes tests, including OrbStack.
- Rust crate-level `tests/*.rs`: contract and integration behavior for Rust crates.

`bun run lint` enforces the TypeScript test suffixes with `scripts/check-test-taxonomy.mjs`.

Default Vitest includes implemented vertical and proxy tests. Character tests are the executable roadmap and run explicitly with `bun run test:character`. E2E tests use `vitest.e2e.config.ts` and are run explicitly with `bun run test:e2e` or `bun run test:e2e:orbstack`.

Environment-gated live tests self-skip until their credentials or infrastructure are present:

- `packages/billing-stripe/test/stripe.live.vertical.test.ts` runs the real Stripe API acceptance path only when `STRIPE_SECRET_KEY` starts with `sk_test` and `STRIPE_PRICE_ID` starts with `price_` (the `.env` placeholders keep dry-runs deterministic and skipped).
- `packages/e2e/test/function-native-generated-worker-live.e2e.test.ts` and `packages/e2e/test/causal-chain-generated-worker-live.e2e.test.ts` run compiler-emitted workers against real PostgreSQL when `ARCHIMANCY_V07_FUNCTION_NATIVE_WORKER_DATABASE_URL` / `ARCHIMANCY_V07_CAUSAL_CHAIN_DATABASE_URL` are set. The causal-chain variant proves the initiating human survives the generated processor hop durably.

# Public Exports

Each workspace package has its own `package.json` with a single public `.` export pointing at `src/index.ts`.
Implementation submodules should stay internal unless they are intentionally re-exported from that index.

### Isolated native PostgreSQL migration recovery

Run the owning compiler regression against locally installed PostgreSQL binaries:

```sh
ARCHIMANCY_E2E_POSTGRES_BIN=/path/to/postgresql/bin bun x vitest run --config vitest.e2e.config.ts packages/compiler/test/application-migrations-postgres.e2e.test.ts
```

The test creates and stops its own temporary Unix-socket-only cluster; it does not
connect to an existing database. It verifies enum commit boundaries, rollback of
the remaining transaction, unchanged-source recovery, idempotent replay and
rejection of edited partial migration history. Without the explicit binary path
the test is skipped and supplies no PostgreSQL qualification evidence.

### Fresh AI package consumers

`bun run check:ai-fresh-consumer` builds and packs the runtime dependency closure,
installs a new consumer with normal external dependency resolution, and verifies both
OpenAI-compatible protocols through a controlled transport. It requires registry
access and uses no provider secrets. Successful runs retain the hash receipt,
lockfile, and install log. Set `ARCHIMANCY_KEEP_PACKAGE_CONSUMER=1` to keep the
full temporary install and archives. This is also part of `check:packages`. See
[the exact scope and limitations](docs/ai-fresh-install-compatibility.md).

Local schedule-control wiring: compiled stream processors with declared application schedule
bindings receive the exact local control endpoint and depend on that process. Missing
control artifacts fail plan validation; unrelated workers receive no schedule endpoint.
Owner-local plan regressions cover declaration order and missing control. Integrated
schedule mutation and single-owner recovery remain unqualified.

Local EventLog projection: selected managed NATS endpoint bindings override cluster
runtime projections for provider kind, servers, stream and subject prefix. This
prevents escaped cluster JSON from reaching local workers; unrelated provider
settings remain intact. Planner regression checks valid JSON and exact endpoint
ownership. Actual worker startup/event round trips remain integrated qualification.

Local supervisor recovery retains its five-attempt budget across immediate post-
readiness crashes, with exponential backoff. A runtime must remain healthy for
60 seconds before automatic recovery receives a fresh budget; explicit reload
and changed-plan reconciliation reset the affected resource budget. Exit time
is captured before queued recovery work so queue delays cannot imply health.

Managed local scheduling: the supervisor supplies the canonical schedule-control
endpoint to its web host. Vite serve omits embedded schedule execution when that
endpoint is present, preventing a second lease owner; standalone Vite retains
its local scheduler and production web builds remain free of schedule execution.
Actual controlled-schedule mutation/restart qualification remains open.

Native GET host routing forwards the original request/path/input to its existing
query gateway using the declared runtime endpoint. TanStack Start uses Nitro
middleware restricted to the generated exact read-path set; unrelated application
paths continue normally. Reserved identity/health paths cannot be read aliases.
Actual packaged service/browser and identity qualification remain open.

HTTP runtime operations expose the native React mutation hook. Its idempotencyKey
option is evaluated per input and sent as the exact request header, overriding
configured defaults without sharing state between calls. Explicit invalid keys
fail before dispatch. Command-only revision/command-ID options are rejected for
runtime hooks. Acknowledgement and transport failure both leave durableResult
unknown; only application-specific retained observation can qualify completion.
Client regressions and a rendered-hook loopback test cover identity/retry routing;
full browser lifecycle and separately deployed workflow recovery remain open.

Code-agent run/cancel declarations preserve the runtime mutation-hook interface.
The controlled workspace regression checks both hooks and the existing fenced run.

Ory issuer validation now accepts HTTP only on localhost,127.0.0.1 or IPv6
loopback and otherwise requires HTTPS. Credentials, query and fragment in issuer
identities are rejected. The local provider qualification script reuses the
maintained browser-login helper and adapter, creates two real password sessions,
and checks anonymous/forged denial, restart retention and selective revocation
using an owned digest-pinned Kratos container and volume with cleanup.

For a subsequent real application acceptance run, add
`--retain /absolute/private-handoff.json` to that qualification command. After
the normal restart/revocation checks, it creates two publisher sessions and one
authenticated nonpublisher, verifies their metadata-derived roles, and retains
the owned provider. The exclusive mode-0600 handoff contains live cookies and
must only be read programmatically; never print or commit it. Sessions last 24h.
The public receipt explicitly records retention, not cleanup. After downstream
tests, verify the container's `archimancy.qualification` label against the handoff
owner, remove that exact container and volume, then its configuration directory
and private handoff. Do not remove unrelated resources or publish the handoff.

Kratos application-role admission uses administrative metadata_public only.
Self-service identity traits never grant roles, even when named role or roles.
Existing deployments storing authorization in traits must move it to controlled
metadata or canonical application grants before privileged access is restored.

Local workflow provider projection correction (2026-09-06): the local compiler
replaces target-specific Hatchet API/engine/TLS/token projections with the exact
allocated loopback endpoints and brokered worker credential. Unrelated provider
settings remain intact. The 31-case local planner suite and filtered deployment
compiler typecheck pass. Actual downstream startup exposed this defect; the
repaired cohort still requires packaged service/recovery qualification.

Local durable event-consumer lifecycle (2026-09-06): compiler artifacts now carry
exact EventLog owner, durable name, contract filter suffixes and acknowledgement/
retry policy for command processors and lakehouse publishers. Local planning
resolves processor capacity from the selected graph and provider prefix from its
local binding. Provider startup verifies retained pull consumers, creates missing
ones through official NATS clients, and fails on incompatible policies without
resetting acknowledgements. Runtime publishers/consumers do not provision broker
infrastructure. The owned real NATS fixture verifies acknowledgement retention
across restart and no redelivery of acknowledged messages. Compiler/reader/planner
regressions protect the declaration handoff; full packaged application acceptance
remains separate and open. External broker lifecycle is not qualified by this test.

Local selected-profile graph admission checks the compiler bundle profile, exact
graph path and digest before installation substitution. A different selected
profile requires recompilation. Legacy unselected graphs remain substitutable.
The focused reader regression and CLI/client typechecks pass.

Managed local NATS startup bounds initial protocol connection retries to30s,
retrying connection/timeout failures after Docker TCP publication. Authentication
and incompatible retained policy failures remain immediate. The real fixture
starts initialization before its owned broker and verifies recovery, durable
consumer acknowledgement retention, restart and cleanup.

Local startup and source rebuilds can consume a compiler-declared
applicationHost.localRuntime executable. The CLI checks its build-root path and
byte digest before handing its Node command to the existing single host process.
Without this artifact, existing web dev commands remain selected. Reader tests
cover mutation, path escape and absence; generated host/runtime acceptance remains
open until the compiler host emitter is adopted and exercised.

## Tests that import application declarations

The generated Vitest configuration uses `archimancyApplicationCallbacks` from
`@archimancy/vite` for modules under `src`. Keep this plugin when customizing tests:
it preserves compiler-owned callback metadata, including imported authorization
helpers, while tests import the actual application declarations. The full
`archimancyVite` build adapter replaces application imports with generated facades
and is not a substitute for this test configuration.

```ts
import { archimancyApplicationCallbacks } from '@archimancy/vite';

export default {
  plugins: [archimancyApplicationCallbacks({ include: ['src'] })],
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
};
```

If authoring modules live elsewhere in the workspace, include those directories
explicitly. An unresolved authorization dependency is an error to fix, not a
reason to bypass authorization in tests. Declaration tests do not replace
compiled-runtime, provider, persistence or recovery acceptance.

The AI provider configuration vertical test also covers direct constructor profile registration, stable identity across profile renaming, same-value qualified sharing, hidden metadata, and rejection of an invalid explicit identity. This does not establish runtime inference or retained-state migration.

The compiler `ai-profile-binding.vertical.test.ts` executes the generated provider-selection bootstrap for default and qualified profile-only AI bindings and checks typed configuration propagation. It does not establish actual inference or credential delivery.

`packages/compiler/test/ai-profile-entrypoint.vertical.test.ts` requires rebuilt
packages: it exercises isolated discovery and full composition compilation of
`fixtures/profile-only-ai-agent.ts`, then checks the actual generated agent
contract for the selected profile's typed endpoint/model.

The internal local PostgreSQL resource tests cover explicit Docker identity and
context, loopback port mapping, content-digest requirement, credential-file references
and rejection before resource effects. They do not prove native Alchemy apply,
secret-state storage, database bootstrap, readiness or retained adoption.

The private-file regression also checks native props through the actual Alchemy
state guard and rejects exposed/symlink files before resource declaration. The
explicit `packages/deployment-alchemy/test/fixtures/qualify-local-postgres.mjs`
campaign requires a named local context and image digest, journals its isolated
resources before effects, and preserves a failed fixture. It is not original
retained-migration proof. Never restart it with new IDs to bypass a failed phase.

### Selected Stream execution boundary policy

`bun run check:module-boundaries` first runs the checker's positive/negative
self-test, then audits the source. Only the two JetStream Stream modules may
consume their listed compiler provenance and portable contribution imports;
other Alchemy modules, compiler subpaths, authoring and direct Kubernetes
imports remain forbidden. The current preexisting boundary findings remain
open; passing the policy self-test does not waive them.
