# AGENTS.md

archimancy: TypeScript framework for describing distributed applications as one typed application graph. TypeScript authoring APIs (`packages/`) compile into Node workloads and WASM reconciliation components executed by the Rust operator host (`crates/`). Active release line is v0.9; see `goal.md`, `docs/manifesto-v09-semantic-completion-and-1.0-readiness.md`, and `docs/v0.9-public-contract.json`. The exact local CI aggregate is `bun run check:v09:ci`.

## Setup and toolchain

- Bun 1.3.13 is the package manager (`bun install --frozen-lockfile`), never npm.
- Rust workspace (`crates/`) uses edition 2024 and needs a current stable toolchain. Rust owns Kubernetes runtime behavior (watches, plan validation, apply); TypeScript owns authoring, compiler contracts, and generated artifacts.
- Biome linter only — formatter is disabled. Do not run `biome format`; match surrounding style.
- `.env` may hold real provider credentials and application secrets. Never commit, inspect, or print them.

## Development candidates and real-application feedback

Use the real consuming application as the primary integration verification.
Prepare a plausible maintained-source candidate, use the simplest supported
identity-traceable development build/install or compatible artifact, reach
application Ready, then make one real warm edit and observe its changed response.
Next measure representative automatic save-to-response, stating whether initial
cold startup and compiler priming are included. Use the actual first failure to
choose the next source correction and rerun the original application path.

A first application run is a test, not a claim of qualification. Do not make
ancillary component proofs, repeated bespoke capsules, whole-cohort double
packing, broad suites or unrelated packaging automatic prerequisites for safe
application feedback. Reuse unchanged evidence and compatible artifacts. After
a meaningful candidate works, batch the appropriate independent review, focused
regressions, broader qualification and recovery before durable acceptance or
release. Apply necessary safety review before genuinely risky or irreversible
effects; this ordering does not waive it.

Keep the maintained source/consumer contract, exact source and artifact identity,
ordinary dependency resolution, production provenance/currentness and compiler
unit checks. No unsupported source alias, installed/generated patch, invented
pass or qualification transfer. Preserve profile/authority/credential/privacy,
publication, heavy-host claim and genuine native-custody safeguards. An unresolved
claim or unsafe host transition blocks that affected execution, not independent
source work; never reset, reap, interrupt or restart to bypass it.

## Test taxonomy (enforced by `lint`)

- `*.vertical.test.ts` / `*.proxy.test.ts`: default Vitest; in-process, no cluster.
- `*.character.test.ts`: executable roadmap promises, run explicitly with `test:character`; may intentionally fail until implemented.
- `*.e2e.test.ts`: opt-in cluster tests via `vitest.e2e.config.ts`; never run by default.
- No other `.test.ts` suffixes are allowed (`scripts/check-test-taxonomy.mjs`).

## Commands

```sh
bun run typecheck            # whole workspace, uses tsconfig.json path aliases
bun run lint                 # biome + check-typecasts + check-static-imports + check-test-taxonomy
                             # + check:runtime-contract + check:docs-consistency + check:release
bun run test:implemented     # sharded vitest (sequential, maxWorkers=1); runs build:packages first
bun run test:character       # roadmap tests
bun run check:rust           # cargo fmt --check + clippy -D warnings + cargo test
bun run check:local          # historical general local gate
bun run check:v09:ci         # exact v0.9 static, package-consumer, docs, evidence, and Rust gate
bun run build:packages       # tsc emit into .package-build then copy to packages/*/dist
bun run archimancy build <entry.ts> --typekro --composition-name <name> --out-dir <dir>   # CLI entry
```

- Many gates (`test:implemented`, `test:v0X:contracts`, `check:v0X:...`) run `build:packages` first. If you run vitest directly after editing a workspace package's src, `vitest.workspace-aliases.ts` resolves `@archimancy/*` to source, so no build is needed for vertical tests.
- Exception: isolated compiler discovery and Vite tests execute the emitted compiler worker. Run `build:packages` first after worker/discovery edits; parent-process source aliases do not rebuild that worker artifact. See `docs/isolated-application-discovery.md`.
- Exception: `packages/cli/test/local-supervisor.vertical.test.ts` launches a plain Node child using the emitted CLI supervisor. Run `build:packages` after CLI changes before this lifecycle test; source aliases do not apply inside the child.
- `test:implemented` shards by default 32 shards / 1 worker (`ARCHIMANCY_TEST_SHARDS`, `ARCHIMANCY_TEST_MAX_WORKERS`) and runs the artifact, reactive, and workflow compiler monoliths in bounded fresh-process groups — compiler tests retain generated ESM graphs, so keep those splits.

## E2E / cluster tests

- Require a local cluster (OrbStack) and explicit opt-in: `ARCHIMANCY_E2E=1 ARCHIMANCY_E2E_CONTEXT=orbstack bun run test:e2e`. `ARCHIMANCY_E2E_LIVE=1` enables tests that exercise the real operator host against the cluster. These mutate the selected context — never run against a context that is not yours.
- E2E config defaults `ARCHIMANCY_BASE_IMAGE=ghcr.io/yehudacohen/archimancy-operator-host:dev` — live tests run against the locally built Rust host. Release gates set `TYPEKRO_LOG_LEVEL=fatal` to keep output readable.

## Generated artifacts and codegen

- `crates/archimancy-runtime-contract/generated/runtime-contract.json` is generated from `packages/runtime-contract/src/index.ts` (`bun run generate:runtime-contract`). After changing runtime contract code, regenerate; `lint` fails if out of sync.
- `packages/*/dist` is build output (created by `build:packages`); never edit.
- `examples/*/routeTree.gen.ts` and example `.archimancy`/`.output`/`dist` dirs are generated and excluded from lint.

## Package boundaries and public API

Before adding a provider, resource, adapter, deployment path, or test harness,
inspect the maintained source, published package, examples, tests, prior
versions, and recovery path for the same capability. Follow the accepted v0.9
RFPs and manifesto, including the documented TypeScript injection signatures
and Drizzle model experience. Reuse the selected binding and graph edge in its
owning executor before introducing another public mechanism.

Profiles are the sole optional assembly-policy selector. Do not add a second
`target`, `installationSpec`, placement or substrate decision to local compiler
or CLI paths. When the selected graph already declares an installation
prerequisite, Alchemy must execute and pass that dependency before its child
resource. Keep existing storage and registry constructors distinct when the
accepted RFP assigns them different semantics; remove only documented migration
aliases through the retained-state migration contract.

Archimancy-owned local containers, volumes, and managed processes must have one
API-owned Alchemy lifecycle and retained operation authority. A local
supervisor may execute that operation; it must not retain a separate resource
graph or lease. Kubernetes resources go through TypeKro under Alchemy. Typed
connection bindings may refer to existing external infrastructure without
claiming its lifecycle. Do not infer an environment provider when a concrete
binding is absent. Preserve documented compatibility constructors and retained
identities until the accepted deployment-state migration is complete. Verify
changes through exact packed artifacts in a real consumer before declaring the
source and downstream path qualified.

- `scripts/check-module-boundaries.ts` enforces strict allowed-dependency rules for portable contracts, maintained feature modules, runtimes, browser adapters, and all `deployment-*` packages. Adding an import to a protected package is a likely lint failure.
- Portable provider-contract packages restricted to Core use its hidden capability declaration registry; normalization and profile resolution remain in the application assembly boundary.
- Maintained feature packages use `@archimancy/archimancy/provider-extension-runtime` for provider metadata. Those extension seams are intentionally absent from the umbrella root used by application authors.
- Each package exposes a single `.` export from `src/index.ts` (plus intentional subpaths). A new subpath entrypoint must be added in three places: the package's `exports` in `packages/*/package.json`, `tsconfig.json` `paths`, and `vitest.workspace-aliases.ts` — where subpaths must be listed before their umbrella `@archimancy/*` entry or vertical tests silently diverge from live tests.
- Public API changes need tests, docs, release notes, and `BACKLOG.md` roadmap updates (`docs/maintainer-policy.md`); throwing placeholders are not acceptable public contracts.

## Docs that matter

- `docs/local-application-lifetime-map.md` is the compact module map and startup/update/readiness/teardown call chain for the local API-owned application lifetime. Use it to recover this lane without rereading historical campaigns.
- `TESTING.md` (test taxonomy), `RECONCILIATION_CONTRACT.md`, `docs/commands.md`, `docs/workflows.md`, `docs/maintainer-policy.md`, `BACKLOG.md` (milestone tags), `RELEASE_NOTES.md`.
