# Generated query schema compatibility

The released042ff638 tuple uses `archimancy.jsonSchemaCallable/v3`. Unreleased
source uses `archimancy.jsonSchemaCallable/v4+sha256:<digest>` (the source identity
below): invalid data throws a validation error;
success returns the accepted data, including ordinary `summary` fields. Earlier
adapters returned an in-band `{summary: message}` error object. A new query runtime
must not accept such a stale adapter as a successful parser.

Current generated/search adapters carry an immutable protocol marker. Query
runtime checks it before invoking a generated callable, and gateway registration
checks both schemas before accepting requests. Original ArkType declarations and
normalized non-callable runtime schemas keep their supported paths. A missing,
wrong, getter-based or mutable marker on a non-ArkType callable refuses with
`APPLICATION_QUERY_SCHEMA_ARTIFACT_VERSION_UNSUPPORTED` and requests a rebuild.
An old callable with only a borrowed ArkType prototype lacks the required root
data. Genuine ArkType parsing does not require one shared constructor identity
across independently bundled libraries. These checks classify compatibility,
not nominal authoring authority.

This marker is a compatibility assertion, not proof of authoring origin,
authorization or selected-binding authority. It is deliberately interoperable
across separately bundled current runtime copies; it must not be used to mint an
operation grant or to authenticate application-supplied executable code.

## Captured web builds on Local and Kubernetes

The maintained Vite publication hook writes `queryValidationProtocol` into both
canonical and compatibility web manifests. Native Local source capture requires
the current value for every captured host, including graphs with no query declarations. Missing or old
values refuse as `LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED`, before
migration inventory, executable-file capture, compiler emission or effects. The
captured protocol also participates in source identity. The historical Local error
code retains QUERY in its name for compatibility; it now covers every captured
host. There is no legacy no-query exemption.

Kubernetes host inference and emission require the current protocol before
contributing a host, reading executable bytes or mutating the output context.
Missing/old/future values refuse with
`APPLICATION_WEB_SCHEMA_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED`. This is a
compatibility check, not Kubernetes execution authority or cluster qualification.

The maintained TypeKro bundle writer stamps `runtimeSchemaValidationProtocol`.
The Local executable inventory checks generated families, operator dispatchers
and standalone hosts; nonempty managed-model metadata also requires the marker,
although it has no Local process reader today. Empty non-executable bundles stay
compatible. Source-hash pins require deliberate compatibility review when the
validator implementation or its work policy changes.

After upgrading, rebuild matched generated query/search artifacts and all captured
server/web artifacts with the same cohort. Merely upgrading the controller does
not change already bundled runtime bytes. There is no HTTP option, environment
fallback, manifest edit or application-source workaround that upgrades stale
validation code. The build manifest records the compiler's protocol; ordinary
manifest/file custody checks still verify the captured bytes. The marker does not
replace those integrity checks.

Source tests cover mixed adapters, early gateway registration, unchanged genuine
parsers, actual native source capture and the pure Vite output hook. A fresh
canonical build, matched captured-web rebuild and native intake remain required
before release qualification. The production change does not rewrite a running
lifetime or enable incremental query placement.

## Source fingerprint enforcement (unreleased)

`scripts/schema-validator-protocol.mjs --check` recomputes the static runtime
source closure rooted at the SDK structural validator and the query validation
consumer. It follows local ESM imports and the focused SDK schema-runtime alias;
it includes the ArkType reference normalizer, work policy and callable/error
helpers. Erased TypeScript imports are excluded. New local runtime dependencies
join the digest; unaccounted external or dynamic imports refuse. Type contracts,
caller-provided parsers, the JavaScript engine and arbitrary runtime state are
not source inputs this tool can authenticate.

The tool hashes exact file bytes, except the string literal holding the protocol
itself. That literal must be a const exported string; executable initializers
are never masked. Sorted relative paths and source digests produce the suffix.
No absolute checkout path or generation path enters it.

The canonical full-package build runs the check before deleting output, invoking
tsc or starting a child. After a reviewed source edit, run:

```sh
node scripts/schema-validator-protocol.mjs --write
```

This refresh writes a DIFFERENT full protocol value into the runtime source;
the semantic prefix can stay v4 while the digest changes. There is no editable
reference hash in a test that can be refreshed while retaining an old marker.
Tests perturb every current source input, require stale refusal, refresh, and
prove the written protocol changed. The gate and updater remain maintainable
source code; deliberately removing them is not an authority bypass they claim
to prevent. Partial debug package builds are not canonical cohort qualification.

The current released042/v3 pack is immutable. This source successor is not
released or native/cluster-qualified. Once released, every captured/generated
artifact must be rebuilt against the exact tuple; v3 artifacts would refuse.

## Wrapper scope and remaining diagnostics

The content fingerprint covers the validator, stable-reference normalization,
keyword/measurement policy and the nominal callable/query adapter corridor. It
includes the closed-context copier. Other runtime message wrappers and compiler
emitter templates are outside that closure: an edit to only their error wording
or forwarding does not change validator semantics or automatically change the
marker. Generated-template changes still require a canonical package build and
rebuilding the affected captured/generated artifacts.

The source follow-up also forwards bounded SDK error fields at command input,
task-operation input, Valkey online projection and workflow-message runtime
boundaries. This is not a complete transport-wide forwarding claim. Open sites:

| Boundary | Owner disposition / closing event |
| --- | --- |
| Saga validation (`application-sagas.ts`) | Source successor preserves the exact TypeError prototype/prefix with the shared closed-context copier. Real deterministic Saga input-before-runtime and output-after-commit regressions plus four revert controls pass; canonical build/rebuilt intake and remote transport remain unqualified. |
| AI TanStack Standard Schema tool issue list | Intentional library contract: returns standard `issues[].message`, not a framework exception/context envelope. Numeric budget counts remain in text; structured framework context is not promised by Standard Schema. |
| Generated agent local-tool, Fetch actor-key, lakehouse row, managed workflow, command query, processor workflow/query and workflow worker wrappers | Source templates now call the existing closed copier through the focused internal `schema-validation-runtime` entry point, keeping message prefixes and validation ordering. Two actual generated functions (workflow input/output and Fetch actor-key) have isolated SDK execution regressions; this is not whole-entry import/startup execution. The other five families and all bundled entries still require maintained emitted-entry execution, canonical build and rebuilt-artifact intake before diagnostic completeness/stable promotion. No release-date promise. |
| HTTP command error response and provider/remote envelopes | Existing bounded public response/error contracts remain unchanged; local wrapper fields are not a promise of end-to-end transport serialization. |

Total synchronous CPU/regex safety remains a separate open issue; bounded
copy/comparison work is not a backtracking deadline.

The generated diagnostic entry point exports only the existing bounded copier; it
does not import the authoring umbrella, normalize/validate data, or mint authority.
Fetch public actor HTTP catches and disconnection validation keep their existing
message-only HTTP response contracts. Agent invocation validation already throws
the SDK error directly and is unchanged. This local Error forwarding does not
upgrade remote/provider error serialization. The validator fingerprint is unchanged
by these wrappers, which are outside its seven runtime source inputs.


The source follow-up guards all seven template families, including both reactive
entry generators. It checks one focused copier import per entry and the inventoried
closed throws, and rejects leftover plain Error throws over SDK error messages.
These guards read actual TypeScript code-generation literals, excluding comments;
21 in-memory source mutations exercise missing imports, flattened throws and an
additional flattened site. This is cheap template coverage, not execution of all
emitted branches or bundles. The two generated-function execution tests remain
the behavioral scope qualified so far. A separate actual workspace-source resolver
callback test uses a minimal workspace without package manifests, proving the new
explicit alias works without package-export fallback; removing the alias fails.

## URI format emitted by authoring schemas

The structural validator supports `format: uri` using the same `URL.canParse`
string predicate as the maintained ArkType 2.2.1 `string.url` authoring schema.
It parses without a relative base and preserves the original accepted value.
It does not fetch a URL, authorize a protocol or claim complete RFC 3986 URI
coverage. Application URL policies remain separate. Unknown formats, including
`uri-reference`, continue to refuse rather than silently losing a constraint.

Support diagnostics inspect the entire schema, including every union branch.
Supporting this emitted format allows a valid alternative branch to validate
without ignoring an unsupported sibling. Nested references, arrays, nullable
branches, enum constraints and existing validation work ceilings remain. Format
work is charged before parsing; native parser CPU is not an instruction meter.

This changes the source fingerprint. Rebuild matched generated query/search and
captured server/web artifacts with the exact new cohort. Source regressions do
not qualify an installed gateway, upgrade an existing callable, enable default
DEV or prove a consumer HTTP failure repaired.
