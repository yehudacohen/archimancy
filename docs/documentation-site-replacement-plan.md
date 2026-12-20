# Archimancy documentation site replacement plan

## Status

Approved direction for a clean-room replacement of the Archimancy documentation site.

Owner-approved revision, 2026-09-05: retain the existing Astro/Starlight/Pagefind foundation;
separate the Building blocks decision guide from a comprehensive reference catalog; preserve
version accuracy and published-link continuity; qualify the first learning path as an external
package consumer before expanding coverage.

This plan supersedes the information architecture, navigation, editorial templates and content
sequence in [Documentation Website and Product Legibility](rfp-v09-documentation-and-product-legibility.md).
It retains that RFP's semantic vocabulary, provider/authority boundaries, version/cohort integrity,
search privacy, accessibility, generated-evidence and release-artifact requirements. The new page
template below governs authored guides; exhaustive detail belongs in the reference catalog.
Replacing prose and navigation does not authorize discarding those engineering guarantees.

The durable source of this plan is `docs/documentation-site-replacement-plan.md` in the main
Archimancy repository. A temporary implementation worktree may carry the same plan, but it must not
be the only copy or the long-term reference.

This plan does not preserve the current site's information architecture, navigation, page structure, prose, or release-oriented framing. Existing pages may be consulted only to recover verified facts. They are not templates and do not define the replacement site's shape.

## Objective

Build concise, task-oriented product documentation that lets a TypeScript developer understand Archimancy, build a useful application, select the correct building blocks, inject implementations, extend supported interfaces, run locally, and deploy without first learning the repository's history or internal architecture.

The documentation describes a cohesive product in evergreen prose. Exact package versions remain
available in the version selector, installation commands, compatibility information and source
metadata. Examples, CLI output and provider evidence must match the selected documentation cohort.
Release history belongs in release notes and migrations, not the primary explanation.

## Product promise

A new reader should be able to answer these questions directly from the documentation:

1. What does Archimancy let me build?
2. How do I create and run an application?
3. How do I expose an HTTP API?
4. Which building blocks exist, and when should I use each one?
5. How do models, queries, views, events, and projections relate?
6. How do I express finite, durable, scheduled, and stateful work?
7. How do I inject dependencies and select implementations?
8. How do configuration and secrets enter the application?
9. Which interfaces can I extend?
10. How do I test, inspect, deploy, and operate the result?

If any answer requires repository search, generated source inspection, or knowledge of an earlier release, the documentation is incomplete.

## Design reference

Use the OpenCode documentation as an information-design reference:

- shallow, stable navigation;
- concrete nouns instead of internal taxonomies;
- one subject per page;
- runnable examples before architectural explanation;
- short paragraphs and small sections;
- dedicated user, extension, and generated-reference surfaces;
- strong search and an on-page outline;
- no release history in the primary learning path.

Do not imitate OpenCode's visual identity or product vocabulary. Apply the same discipline to Archimancy.

## Non-negotiable principles

### Start from scratch

- Remove obsolete authored pages from the current-site build only after replacement coverage and cutover checks pass. Keep immutable historical version artifacts.
- Inventory every previously published page URL and important deep link. Assign a preserved route, specific redirect, historical destination, or explicit retirement page; do not silently break links or redirect everything to the home page.
- Replace authored prose and navigation independently of the site generator. Keep a reproducible previous deployment for rollback.
- Do not carry forward the current sidebar taxonomy.
- Do not rewrite existing pages in place.
- Recover facts from source, tests, examples, and public contracts.

### Document the product, not a release

- `/docs` is the stable product entry point. `/docs/current/` resolves to the latest qualified stable snapshot; explicit immutable version routes remain available.
- Version selection switches guides, examples, API/CLI reference, provider evidence and search scope together. Do not mix release trains.
- Preview content has an explicit path and visible maturity label and cannot overwrite or masquerade as stable content. If the desired contract is preview-only, say so and offer the appropriate path.
- Canonical metadata and redirects identify the selected stable/versioned content consistently. Never treat the current checkout as a released contract merely because its docs build.
- Ordinary pages use present-tense product language.
- Preview or maturity labels attach to individual capabilities when necessary.
- Release notes and migrations are isolated from the learning path.

### Optimize for successful use

- Lead with the smallest complete example.
- Explain surprising semantics immediately after the example.
- Prefer direct API names over conceptual synonyms.
- Give every public building block exactly one canonical guide.
- Link to canonical guides instead of repeating explanations.
- Treat framework guarantees, failure modes, and ownership boundaries as part of the API.

### Be terse

These are editorial targets, not mechanical release gates. Preserve necessary prerequisites,
meaning and material guarantees rather than compressing them to meet a word count.

- Opening explanation: normally no more than two short paragraphs.
- Aim to show the first useful code example without scrolling at the declared desktop review viewport; do not hide necessary setup or compromise mobile/zoom accessibility to achieve it.
- Paragraphs: normally one to three sentences.
- Sections: normally under 300 words.
- Avoid origin stories, roadmap discussion, defensive prose, and repeated architectural claims.
- Put exhaustive signatures and option inventories in generated API reference.

### Keep examples true

- Every TypeScript example must typecheck against its exact documented package cohort, with complete fixture context where a displayed excerpt omits setup.
- Quickstarts and tutorials execute in CI from a clean external-consumer directory using the displayed commands, package exports and a recorded lockfile/toolchain. No monorepo source aliases, undeclared dependencies or private imports.
- Stable documentation uses published release packages. Preview qualification may use immutable packed artifacts from a clean candidate; label and record that distinction.
- CI executes the shown HTTP calls, checks expected results and errors, runs the tutorial's test, and verifies setup and cleanup. Generate plan/explain examples from the same fixture and cohort.
- Examples must use public imports and preferred syntax only.
- Never document compatibility shims or internal helper APIs as the golden path.
- Snippets should be imported from tested fixtures or validated by a snippet compiler.

## Top-level experience

The header exposes four stable destinations:

1. **Docs** — learn and use the framework.
2. **Examples** — complete maintained applications and guided walkthroughs.
3. **Extend** — implement framework interfaces and providers.
4. **API** — the comprehensive reference catalog: public building blocks, packages, symbols, extension contracts, CLI, configuration, diagnostics and qualified provider guarantees.

Building blocks answers “which should I use?” The reference catalog answers “what exists, what is
its exact contract, and what does this option mean?” Both are required, with links in both directions.
The catalog is a curated entry point over generated authoritative detail, not raw TypeDoc output
or a second hand-maintained semantic specification.

Search spans all four destinations but labels results by destination.

## Documentation information architecture

```text
Introduction
Quickstart
Building blocks

Build
  Application
  Operations
  HTTP APIs
  Authentication and authorization
  Models
  Queries
  Views
  Events
  Event handlers
  Projections
  Batch processing
  Stream processing
  Jobs
  Workflows
  Sagas
  Schedules
  Actors
  Kubernetes reconciliation
  ML models
  Agents
  Tools
  Signals and reviews
  Files and object storage

Configure
  Dependency injection
  Profiles
  Configuration
  Secrets
  Local development

Deploy
  Deployment overview
  Kubernetes
  AWS
  External services
  Plans and lifecycle

Operate
  Testing
  User journeys
  Observability
  Troubleshooting

Examples
  GuestBook
  Chirp
  Agentic Start

Extend
  Extension interfaces
  Capabilities
  Runtime providers
  Infrastructure providers
  Data providers
  Event providers
  Workflow providers
  Actor providers
  Identity providers
  AI providers
  Web adapters
  Provider contract tests

Reference
  Catalog
  Public building blocks
  Extension contracts
  Configuration and options
  Packages
  CLI
  API symbols
  Provider guarantees
  Diagnostics
  Migrations
  Release notes
```

The sidebar may group these pages, but it must not invent parallel conceptual categories that duplicate them.

## Foundational pages

These pages must be excellent before broad reference coverage begins.

### Introduction

Purpose: explain the product in under five minutes.

Required content:

- one-sentence product definition;
- a compact example showing an application, model, operation, and dependency;
- what the application graph gives the developer;
- what Archimancy owns and what providers own;
- three representative application shapes;
- links to Quickstart and Building blocks.

Keep release-history/status discussion, architecture history, competitive positioning and exhaustive capability lists out of introductory prose. Standard version and maturity indicators remain visible.

### Quickstart

Purpose: produce and run a useful application in approximately ten minutes.

The reader must:

1. scaffold an application;
2. declare a small relational model;
3. implement a typed create operation;
4. implement a typed query;
5. expose `POST` and `GET` HTTP routes;
6. provide a local transactional database;
7. run the application;
8. call both routes;
9. inspect the resolved implementation plan;
10. see the next path for deployment.

The page states supported OS/toolchain, package cohort, required local services and ports, and
whether container/cluster access is needed. Start timing from that declared environment; record
installation/download time separately. Do not advertise an unmeasured ten-minute outcome.

Include the minimal configuration and secret-reference setup, database initialization, one
public testing pattern, exact expected responses, common startup/validation errors and stop/cleanup
commands. Link to canonical configuration/testing pages that ship in the same slice. No secret
values belong in generated plans or captured output. Distinguish local development credentials
from production setup.

Acceptance requirement: CI creates the clean external-consumer project, executes the exact setup,
HTTP requests and test shown, checks the outcomes and cleans up only its owned resources. A
clean-context reviewer follows the same instructions without maintainer help.

### Building blocks

Purpose: help an application author choose the right primitive for a concrete task.

Begin with the common application path and compact decision tables. For each choice, show the
problem, the distinguishing guarantee, when to choose its neighbor, and the next canonical guide.
Use minimal syntax where it makes the choice clearer. Progressively disclose less common choices;
do not turn this page into a signature/option inventory.

Provide links to the comprehensive reference catalog and every relevant canonical guide. Catalog
coverage is exhaustive; this learning page prioritizes comprehension and selection.

The page must make neighboring choices explicit, especially:

- query versus view;
- event handler versus reconciliation;
- projection versus ordinary write;
- batch versus stream processing;
- job versus workflow;
- workflow versus Saga;
- workflow versus actor;
- ML model versus agent;
- capability versus provider.

### Reference catalog

Purpose: provide complete, searchable coverage of the supported public surface for the selected
version, independently of the introductory Building blocks guide.

The catalog contains application-facing primitives, supported extension interfaces, public package
exports/subpaths and symbols/types, configuration/options, CLI commands, diagnostics and provider
guarantees. Classify deprecated/transitional APIs with migration links; exclude internal-only
surfaces from ordinary public navigation. Preview surfaces must be visibly distinguished.

Each catalog entry supplies:

- stable identifier, public name/import or invocation, package and selected version/maturity;
- a short human explanation and link to its canonical use/extension guide;
- generated signatures, parameters/options, defaults, constraints and result/error types;
- links to the normative behavior, failure/consistency/authority contract and runnable examples;
- provider applicability and qualification evidence scoped to the exact method/profile/cohort;
- deprecation/compatibility information and related symbols where applicable.

Use curated explanations with generated detail from the same public contract catalog used for
coverage checking. A public symbol requires a catalog entry, not necessarily its own authored
guide; related symbols may share one canonical concept guide. Do not invent defaults or portability
guarantees absent from contracts and evidence. Missing structured source metadata becomes a
visible coverage gap to fix in the owning source rather than a prose-only claim.

Support browsing by task/concept, package and extension family, plus exact symbol/CLI/diagnostic
search. Search results label destination, version and maturity and lead to the right symbol anchor.
Keep generated reference visually readable with useful examples; do not dump raw declarations
into a single enormous page. Deep links and cross-links are validated.

### Dependency injection

Purpose: explain the framework's central composition experience without exposing deployment internals.

Use one progressively enhanced example to cover:

- declaring a dependency;
- `provide()`;
- default implementations;
- typed qualifiers;
- provider dependencies;
- application and profile bindings;
- local and production bindings;
- configuration-derived bindings;
- test substitutes;
- inferred infrastructure;
- resolution errors;
- inspecting the resolved plan.

This page is the canonical owner of dependency-injection semantics. Other pages link to it.

### HTTP APIs

Purpose: make it obvious how to expose application behavior.

Required content:

- typed request and response contracts;
- read and mutation routes;
- validation failures;
- authenticated identity and authority;
- invoking ordinary operations;
- starting and boundedly awaiting workflows;
- streaming and SSE;
- errors and status mapping;
- Vite/TanStack Start integration;
- deployment implications.

Raw request, response, socket, and framework context objects must not appear as durable workflow inputs.

### Extension interfaces

Purpose: show every supported way to extend the framework and where responsibility lies.

Provide an inventory with these columns:

| Interface family | Application sees | Framework owns | Extension owns | Required evidence |
| --- | --- | --- | --- | --- |
| Capability | Typed semantic handle | Selection and admission | Contract definition | Type and contract tests |
| Runtime provider | Same semantic handle | Invocation boundary | Concrete execution | Lifecycle and recovery tests |
| Infrastructure provider | Capability request | Planning and ownership rules | Physical resources | Deployment lifecycle tests |
| Data provider | Models, queries, views | Logical data semantics | Storage implementation | Consistency tests |
| Event provider | Events and processors | Delivery contract | Broker and checkpoints | Replay and failure tests |
| Workflow provider | Callable workflow | Durable semantics | Engine integration | Restart and cancellation tests |
| Actor provider | Callable actor | Actor contract | Stateful runtime | Placement and recovery tests |
| Identity provider | Trusted principal | Admission contract | Authentication integration | Forgery and expiry tests |
| AI provider | Typed model or agent | Capability contract | Inference endpoint | Tool, stream, and error tests |
| Web adapter | Application operations | Admission and serialization | Framework integration | SSR/client/runtime tests |

Each family links to a focused provider-author guide.

## Canonical building-block page contract

Every page under **Build** follows this structure:

1. **Outcome** — what the building block does, in no more than two sentences.
2. **Example** — smallest complete, compilable use.
3. **Use it when** — concrete selection guidance.
4. **Behavior** — execution, durability, consistency, and ownership.
5. **Common options** — only the options most readers need.
6. **Failure and recovery** — bounded and explicit.
7. **Test it** — the smallest public testing pattern.
8. **Related** — no more than three canonical links.
9. **API reference** — generated signature link.

Do not repeat installation, dependency injection, configuration, or deployment tutorials on every page.

## Example strategy

Examples are product documentation, not marketing screenshots or test-fixture catalogues.

### GuestBook

Demonstrates the minimum complete application:

- model;
- write operation;
- query and view;
- HTTP API;
- event and projection;
- local profile;
- one deployable target.

### Chirp

Demonstrates composition and distributed behavior:

- multiple models;
- event-driven timelines;
- stream and batch processing;
- analytics;
- object storage;
- reconciliation;
- deployment profiles.

### Agentic Start

Demonstrates a production-shaped agentic SaaS application:

- identity and tenants;
- agents and tools;
- durable workflows;
- signals and reviews;
- documents and artifacts;
- billing;
- observability;
- configurable providers.

Each example receives:

- a one-page architectural map;
- a guided path through important source files;
- commands to run it;
- a description of which building blocks it demonstrates;
- links back to canonical building-block guides.

The examples do not redefine framework semantics.

## Technical implementation

### Site foundation

- Retain the existing Astro/Starlight static shell and same-origin Pagefind search. Rebuild the content tree, navigation and restrained theme on this foundation.
- Replace the generator/search implementation only for a demonstrated limitation, with a recorded decision and preservation of versioning, search privacy, URLs, accessibility and build contracts. The rewrite alone is not a reason to replace it.
- Use a responsive documentation layout with header navigation, left sidebar, main article, and right on-page outline.
- Provide full-text search, keyboard navigation, anchored headings, copy buttons, code highlighting, and mobile navigation.
- Use a restrained visual system optimized for reading code.
- Publish canonical metadata, sitemap, social metadata, and accessible landmarks.

### Content sources

- Authored guides live in the new documentation tree only.
- The comprehensive reference catalog combines curated navigation/explanations with generated public exports, declarations and canonical contract metadata, pinned to the documented cohort.
- A shared coverage manifest maps public IDs to catalog entries, canonical guides, maturity, fixture IDs, source ownership and applicable evidence; it is not an alternative source of API semantics.
- CLI reference comes from the actual command registry.
- Diagnostic reference comes from the diagnostic registry.
- Provider guarantees come from machine-readable qualification evidence.
- Code snippets come from compile-checked fixtures wherever possible.

### Build-time validation

The documentation build must fail for:

- broken internal links;
- missing page metadata;
- duplicate canonical guide ownership or conflicting catalog identifiers;
- a supported public surface missing its catalog entry, or a building block missing its canonical guide in the declared publication scope;
- examples that do not typecheck;
- runnable tutorials that fail;
- internal-only package imports;
- stale symbols or signatures;
- mixed guide/example/package/CLI/provider-evidence cohorts or unsupported maturity claims;
- release-history framing in ordinary guides; exact versions in install commands, version controls and compatibility metadata remain valid;
- missing published-URL dispositions, broken redirect destinations/anchors or redirect loops;
- orphan pages not reachable from navigation or search;
- inaccessible heading order or missing code-block labels.

## Work plan

### Phase 1: Freeze vocabulary and coverage

1. Inventory all public application-facing exports.
2. Inventory all supported provider and adapter interfaces.
3. Inventory CLI commands, diagnostics, packages, and maintained examples.
4. Assign each public concept one canonical documentation owner.
5. Mark internal, transitional, deprecated, and generated-only surfaces.
6. Produce a machine-readable documentation coverage manifest distinguishing catalog entries from authored guide ownership.
7. Inventory published URLs/deep links and assign cutover dispositions.
8. Pin the initial documented package/toolchain/provider-evidence cohort and classify its stable/preview status.

Exit criteria:

- every intended public building block has one name and one destination page;
- duplicate or conflicting vocabulary is resolved;
- all public surfaces have an explicit coverage state; missing required guide/catalog entries fail the publication gate;
- unpublished work-in-progress entries remain visible in the manifest without pretending to be complete. A limited first-slice preview may build against its declared scope; it cannot pass full replacement acceptance.

### Phase 2: Build the clean site shell

1. Create the new top-level header and sidebar.
2. Establish page layouts and the canonical page template.
3. Configure search, syntax highlighting, anchors, and code copying.
4. Establish `/docs` as the stable entry point, with coherent current/version/preview routing and version-scoped search.
5. Add separate namespaces for examples, extension guides, API reference, migrations, and releases.
6. Add placeholder pages only when clearly marked and excluded from public launch.

Exit criteria:

- the new navigation works on desktop and mobile;
- no current authored page is presented in the new site;
- ordinary navigation uses product vocabulary while version selection and maturity remain visible and coherent.

### Phase 3: Deliver the essential learning path

Write and validate, in order:

1. Introduction;
2. Quickstart;
3. Building blocks;
4. Dependency injection;
5. HTTP APIs;
6. Models;
7. Queries;
8. Views;
9. Events;
10. Event handlers;
11. Operations and application authentication/authorization;
12. minimal Configuration, Secrets, Local development and Testing guides needed by Quickstart;
13. Reference catalog navigation and complete entries for the first-slice public surface.

Exit criteria:

- a new reader can build and call a working API;
- every shown example compiles;
- the Quickstart runs as a clean external package consumer in CI, including expected output, its test and cleanup;
- no step depends on unexplained framework vocabulary.

### Phase 4: Complete application building blocks

Write and validate:

- projections;
- batch processing;
- stream processing;
- jobs;
- workflows;
- Sagas;
- schedules;
- actors;
- Kubernetes reconciliation;
- ML models;
- agents;
- tools;
- signals and reviews;
- files and object storage.

Exit criteria:

- every item on Building blocks links to a complete canonical guide;
- neighboring primitives have explicit selection guidance;
- recovery and failure semantics are documented for durable primitives.

### Phase 5: Complete configuration and deployment

Expand the configuration, secrets and local-development guides introduced in Phase 3, and validate:

- profiles;
- configuration;
- secrets;
- local development;
- deployment overview;
- Kubernetes;
- AWS;
- external services;
- plans and lifecycle.

Exit criteria:

- the same application is shown with local and production bindings;
- secrets never appear as materialized graph values;
- deployment ownership and deletion behavior are explicit;
- all deployment commands are exercised in maintained tests or release gates.

### Phase 6: Complete extension documentation

1. Publish Extension interfaces.
2. Write one focused guide per extension family.
3. Document required lifecycle, consistency, security, and evidence contracts.
4. Provide minimal provider templates.
5. Publish provider contract-test instructions.

Exit criteria:

- an external author can identify the correct seam without reading framework internals;
- each provider guide distinguishes framework and provider responsibilities;
- minimal implementations compile and their contract tests run.

### Phase 7: Complete operations, examples, and reference

1. Expand the initial testing guide and write journeys, observability and troubleshooting guides.
2. Add the three maintained example walkthroughs.
3. Complete the reference catalog across public building blocks, extension contracts, configuration/options, packages, symbols, CLI, diagnostics and provider guarantees.
4. Add migration and release-note sections outside the learning path.
5. Implement and test every published-URL/deep-link disposition from the cutover inventory.

Exit criteria:

- reference generation is deterministic;
- examples link to relevant source and canonical guides;
- diagnostics are searchable without dominating primary navigation.

### Phase 8: Qualify and cut over to the replacement

1. Verify replacement coverage and URL dispositions before removing obsolete authored pages/navigation from the new current-site build.
2. Preserve historical version artifacts and a reproducible rollback deployment. Redirect superseded routes; keep valid preview/version routes and accurate maturity metadata.
3. Run link, accessibility, responsive, search, snippet, and tutorial checks.
4. Run the clean-reader task scripts below without repository context; record completion, errors, timing and requests for help.
5. Conduct an expert review for semantic accuracy and missing guarantees.
6. Qualify an isolated preview, navigate every published page, verify version/search/redirect behavior and exercise deployment rollback before production cutover under the applicable publication authority.

Exit criteria:

- no obsolete authored page ships as current documentation; historical snapshots remain accessible;
- the documentation coverage manifest is complete;
- all automated gates pass;
- both clean-reader and expert reviews have no release-blocking findings.

## Clean-reader acceptance tasks

Freeze the task prompts, review viewport, supported environment and expected destination/outcome
before the review. Use a reader without repository history or maintainer coaching; internal
walkthroughs prepare the test but do not substitute for that evidence.

- From `/docs`, identify what can be built and find Quickstart.
- Complete the documented scaffold → database → POST/GET → test → explain → cleanup path; target
  approximately ten minutes from the stated prepared environment and report observed time/failures.
- For a concrete background-work requirement, select job versus workflow or actor and explain the
  distinguishing guarantee using Building blocks.
- Find an exact API option/default, a public import, a diagnostic remedy and a provider guarantee
  through the reference catalog/search. Record each lookup separately; target under thirty seconds
  for locating the correct destination, not for understanding or completing an entire task.
- Locate the extension seam and contract tests for implementing a provider.
- Switch versions and follow an old published link without mixing contracts or losing context.
- Repeat core navigation/search/code-copy interactions by keyboard and on mobile; validate
  accessibility and bounded static rendering under the retained RFP requirements.

Any incorrect API/provider/authority claim, broken prerequisite, unsatisfied required task or
inaccessible core interaction is a release-blocking finding. Record misses against timing targets,
fix discoverability/flow problems and repeat the affected tasks; never claim a target was measured
or passed from code inspection alone.

## Priority order

If implementation must be staged, prioritize by user value:

1. Quickstart, including its local setup/configuration, first test, expected output and cleanup
2. Building blocks decision guide and reference-catalog navigation
3. Dependency injection
4. HTTP APIs, operations and application authentication/authorization
5. Models, queries and views, with matching catalog entries
6. Events and event handlers
7. Extension interfaces and their reference entries
8. Durable and distributed execution
9. Expanded configuration and deployment
10. Complete examples, operations and remaining reference coverage

Do not spend time polishing generated diagnostics or migration pages while the first seven items remain incomplete.

## Definition of done

The replacement is ready when:

- the current authored structure/prose has been replaced after coverage and link continuity checks, with historical snapshots and deployment rollback retained;
- primary prose is evergreen while every page/example/reference/provider claim belongs to a coherent identifiable version;
- a new user can build, run, and call an HTTP application from Quickstart alone;
- Building blocks is a clear, accurate decision guide with links to canonical use guides;
- the reference catalog comprehensively covers the supported public surface with searchable generated detail and curated explanations;
- dependency injection has a dedicated, end-to-end guide;
- every public building block has one concise canonical page;
- every supported extension interface is discoverable and documented;
- all snippets typecheck against their documented cohort, and tutorials execute as clean external consumers with verified outcomes and cleanup;
- public API, CLI, provider, and diagnostic references are generated from authoritative sources;
- navigation is shallow, predictable, searchable, responsive, and accessible;
- no page requires historical Archimancy knowledge to understand the current product;
- independent clean-reader task results satisfy the recorded navigation/quickstart acceptance criteria, with no unresolved release-blocking findings.

## Explicit non-goals

- Preserving the current documentation site's prose or structure.
- Documenting every internal package or implementation detail.
- Turning RFPs, scorecards, or release qualification ledgers into user documentation.
- Repeating exhaustive option tables in authored guides.
- Maintaining multiple canonical explanations for the same primitive.
- Describing future capabilities as if they are currently supported.
- Hiding material provider differences behind vague portability claims.

## First implementation slice

The first pull request should contain:

1. the rebuilt Astro/Starlight shell, navigation and Pagefind search, preserving coherent version/maturity routing;
2. Introduction;
3. Quickstart backed by a clean external-consumer executable fixture;
4. the minimal configuration, secrets, local setup, test, expected outcomes, troubleshooting and cleanup needed to finish Quickstart;
5. Building blocks as the decision guide and a distinct reference catalog with complete entries for the first-slice surface;
6. Dependency injection and HTTP APIs, including ordinary operations and request authority;
7. snippet checks, external-consumer tutorial execution and cohort/link/catalog coverage gates for the declared slice;
8. a published-URL disposition inventory and isolated preview build; the old production site stays available until complete cutover qualification.

This slice is intentionally vertical. It should prove that the replacement is useful before the remaining pages are authored.
