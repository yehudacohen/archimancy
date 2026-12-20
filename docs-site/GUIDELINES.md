# Writing the Archimancy documentation

These are the rules for every page under `src/content/docs`. Writers, human or agent, read this file and the
page's brief before writing. The brief says what one page must cover; this file says how every page is written.

## The story every page tells

Archimancy has one pitch: **one program, many processes, your infrastructure.** Every page serves part of it.
Write so a reader who lands on any page meets the same three ideas in the same words.

| Idea | Say | Don't say |
|---|---|---|
| **One program** | You describe a distributed application as one TypeScript program, composed from building blocks. The pieces stay connected, so you and a coding agent can see how they fit together. | "Microservices framework", "many services", or anything that makes the reader assemble separate apps. |
| **Many processes** | The compiler decides which pieces share a process; a profile can regroup them. Modules group code by feature, not by process. | That a module, file or feature is a deployment unit, or that everything runs in one process. |
| **Your infrastructure** | For each environment, a profile injects a runtime assembled from the infrastructure components you choose. The plan shows every provider before anything is created. | "Abstracts the infrastructure away", "zero config", "Archimancy handles the infrastructure for you", or code that names a provider where a capability belongs. |

- **Separate, not hidden.** The application and its infrastructure stay apart, and the infrastructure stays
  visible: in the profile, in `explain()`, in the plan. Name other tools only on
  [how it compares](src/content/docs/learn/why/how-it-compares.mdx), with where each is stronger.
- **Show it, don't announce it.** Tie a page to an idea where its content already does: a building block page
  shows the capability the program names and the providers a profile can inject; a runtime page shows what the
  profile assembles and which processes run; a how-to that changes placement or providers changes a profile,
  not the program. One sentence that connects is enough; never paste the slogan into a page.
- **Keep the words.** "Program", "building block", "profile injects", "runtime", "process", "plan". Use them
  the same way everywhere, and link the first use to the glossary.

## Rules for every page

### Accuracy

- Every claim traces to source. Read the brief's "Read first" files, and check API names against
  `packages/dev/skills/archimancy-authoring-review/references/public-surface-map.md`.
- Never invent an API, option, default or behavior. If a feature is missing or immature, say so with its
  maturity label. If a page cannot be written honestly, stop and report why instead of padding it.
- Every complete TypeScript example is a checked example (see [Checked examples](#checked-examples)). A short
  fragment is allowed only with a filename title and a link to the complete example it comes from.
- Show only commands you ran, with their real output. Trim output, but never edit it into something it wasn't.

### Never on a page

- Private products, packages or customers. The private-names check runs on every branch; only public
  `@archimancy/*` packages appear in prose and examples.
- Internal history: RFP names, branch names, release-train or maintainer vocabulary ("cohort", "fenced
  authority", "v0.8 baseline"). Write for someone who has never seen the repository.
- Example domains taken from real products. Use the running example below, or a neutral one.

### Voice

- Plain English, second person, present tense, active voice. Short sentences.
- No "simply", "just", "easily", "blazing" or "seamless". No claim without a way to see it is true.
- Define a term the first time it appears and link it to the [glossary](src/content/docs/reference/glossary.mdx).
- One page does one job: tutorial, how-to, concept or reference. Link to other pages instead of repeating them.
- Give the context first. Before a list, a table or code, say in prose what the reader is looking at and why it
  matters. Reasoning, trade-offs and "why" are prose; tables and lists are for parallel facts only.
- Write connected paragraphs, not notes. Each section should read as a short explanation a colleague would
  give, with sentences that lead into one another. Cut words, never the connective tissue.
- Leave a section out entirely when it does not apply; never write "N/A".

### Openings

- **Define, then elaborate.** A building block, concept or runtime page opens with what the thing *is*: its
  glossary definition, in the same words, linked to the glossary. Then a short paragraph of elaboration (the one
  idea that makes it work, and where it sits between program and profile), then when to use it and what to use
  instead. If the glossary definition is weak, improve the glossary and the page together.
- **No contrived scenarios.** Don't open with a dramatized story ("When two agents claim the same ticket at the
  same moment…") or a list of things that go wrong. State what the thing is and does. Concrete examples belong in
  the example section, described literally.
- A how-to or tutorial page opens by saying plainly what you will do and what you will have at the end.

### Shape

- The title is the only H1. Each H2 answers one question.
- The opening follows [Openings](#openings): a definition for building blocks, concepts and runtimes, or what
  you will do for how-tos. No "After reading this page you will know…" sentences.
- End with two to four "Next" link cards.
- Components, only where they fit:

  | Component | Use for |
  |---|---|
  | `Steps` | procedures, in order |
  | `Tabs` / `TabItem` | real alternatives: Local, Kubernetes and AWS EKS; create or connect |
  | `Aside` | at most two per page: a warning that saves the reader a mistake, or a necessary note |
  | `CardGrid` / `LinkCard` | "Next" and section overviews |
  | `FileTree` | project layouts |
  | `Badge` | maturity: stable, beta or preview |
  | `Code` | checked examples, imported from `docs-site/examples` |

- Building-block and runtime pages show their maturity badge next to the title, taken from
  `docs/v0.9-public-contract.json`.

### Diagrams

- Draw a diagram only when a person understands the idea faster with it: a flow across components, a state
  machine, a failure and retry path, a request sequence. No decorative diagrams. Most pages need none.
- Use Mermaid, written as a `mermaid` code block. The source is text, so agents read it as well as people.
  For the rare richer visual, use an HTML component built from real text and semantic markup, never an image.
- Every diagram must parse: `bun run check:docs-diagrams` (part of `check:merge`) parses each block with the
  Mermaid bundle the site ships. Node ids are not Mermaid keywords: `graph`, `end`, `subgraph`, `style`, `class`,
  `click`, `default` fail.
- Give every diagram a one-line caption saying what it shows, so prose and diagram cannot quietly disagree.
- The page must still make sense to someone who cannot see the diagram.

### Readable by agents

- Every page makes full sense as plain markdown.
- Headings are descriptive ("Retry a failed step", not "Details"). Code blocks carry a language and a
  filename title.
- The frontmatter `description` is one routing sentence of at most 160 characters that says when to use the
  page, for example "Use this page to run work that survives restarts and retries failed steps."
  `llms.txt` is generated from these descriptions.

### Done when

- The site builds and `bun run check:v09:docs` passes.
- The page's examples typecheck, the private-names check passes and every link resolves:
  `bun run check:docs-links` (part of `check:merge`) checks each link between pages against the target page
  and its heading or `id` anchors, from the page sources, so a link to a moved reference entry fails.
- The page brief is removed.
- Someone new to Archimancy can follow the page without opening another tab.

## The running example

Tutorials and building-block pages share one neutral product: **a support inbox with an AI triage agent**.
Customers send messages; messages become tickets; a triage agent labels and routes them; risky actions such as
closing a ticket for a customer or issuing a credit need a person's approval; agents use the inbox through MCP
tools. Reuse its models (`Ticket`, `Message`, `Customer`, `Team`) wherever they fit, so readers meet the same
names across pages. Use something else only when the block has nothing to do with a support inbox.

## Checked examples

- Complete examples live in `docs-site/examples/<page-slug>/`, one folder per page, mirroring the page's path.
- The working method for writers, human or agent, is the [`archimancy-docs-writing` skill](skills/archimancy-docs-writing/SKILL.md).
- `bun run --cwd docs-site check:examples` typechecks every example against the public packages' source and
  fails if an example imports a private package.
- Import an example into a page and render it with `Code`:

  ```mdx
  import { Code } from '@astrojs/starlight/components';
  import application from '../../../../../examples/building-blocks/behavior/workflows/application.ts?raw';

  <Code code={application} lang="ts" title="src/application.ts" />
  ```

- Tutorial parts keep a full app snapshot per part in `docs-site/examples/learn/tutorial/part-N/`.

## Page types

Each page's brief names its type. Follow the template for that type, in order.

### Start here

- **Quickstart:** a working application in five minutes, as `Steps` with at most ten commands, each followed by
  its expected output. End with one live code change that Biomancy applies without a restart.
- **What is Archimancy:** 300–500 words, one diagram, and one example of a program with two profiles.
- **How it works:** one diagram of graph, compiler, profiles, providers, plan and runtime, then one small app
  followed through each stage.
- **Build it with your agent:** the copy-paste prompt and a link to the Agents section.
- **Choose a starting point:** a table of the starters with the command for each, linking to Starters.

### Starters

- What the starter contains (a `FileTree` of the generated project), when to pick it, the exact create
  command, and what to change first.
- Say which generated files the reader owns and which come from maintained modules.
- 400–900 words.

### Why Archimancy

- Order: the problem; the idea; a concrete example (the same handler under two profiles); trade-offs,
  including an honest "when Archimancy is not the right choice".
- Comparisons describe the other tool in its own terms, link its documentation, and say where it is stronger.
  State plainly that Archimancy deploys through Alchemy v2 and TypeKro.
- 600–1200 words.

### Tutorial

- One project across all parts, on one path: no tabs, no branches.
- Each part: what you will build, with the result shown; the starting point (the previous part); `Steps`; a
  checkpoint with expected output; "What just happened" in three to five sentences that link to concepts; the
  next part.
- Each part has a full app snapshot in `docs-site/examples/learn/tutorial/part-N/`. 15–30 minutes per part.

### Concept

- Order: a one-sentence definition; why it exists; how it works (a diagram if it helps); a small example;
  guarantees and boundaries; common misconceptions; related pages.
- No procedures; link to how-tos instead. 600–1500 words.

### Section overview

- One paragraph, then a table of the section's blocks with a "use it when" column, and short hints for choosing
  between similar blocks. At most 400 words plus the table.

### Building block

The core template. Sections in this order; leave out any that do not apply.

| Section | What it holds | Budget |
|---|---|---|
| Opening (no heading) | What it is and when to use it; "Use ___ instead when …" | 2–4 sentences |
| Declare it | The smallest complete example, then a table of key options: option, type, default, effect | 1 example and 1 table |
| Use it | Calling it from handlers, clients or agents | 1–3 short patterns |
| What your program can rely on | The guarantees every provider must meet, and the failure behavior your code sees: retries, idempotency, ordering, timeouts, unknown outcomes, crashes and redeploys. A table: "If ___ fails → you see ___ → do ___" | 1 table and at most 5 bullets |
| What it compiles to | The workloads, tables, streams, permissions and routes it produces: a plan excerpt or a small diagram | 1 excerpt or diagram |
| Providers | `Tabs` for Local, Kubernetes, AWS EKS and, where it applies, Satellite. Each tab: the provider and its technology, its settings, **what this provider adds** (stronger ordering, retention, throughput, failover) and failure modes specific to it, and a link to the runtime page | Short per tab |
| Authority | Who may call it; the roles, grants or approvals involved | 2–4 sentences or a small table |
| Test it | One test-fake or journey example | 1 example and 1 sentence |
| Operate it | What shows in traces and the console, its diagnostic codes (linked to the reference) and recovery or replay | At most 5 bullets |
| Limits | Size limits, quotas and known gaps | At most 6 bullets |
| Related | Link cards | 2–4 cards |

600–1500 words, three to six code blocks. Detailed provider comparisons belong in the provider catalog, not
here.

### Runtime

Sections in this order:

1. **What it's for:** who uses it and when, with its maturity.
2. **What it runs on:** a table of capability, provider, technology, pinned version (from
   `scripts/infrastructure-pins.json`), where it runs (process, container or managed service), and a link to its
   card on the Built on page.
3. **Select it:** code showing the profile choice.
4. **Create or connect:** one subsection per capability, with `Tabs`:
   - **Create:** Archimancy provisions it; code with the main options.
   - **Connect:** bind to something that already exists (a database, a cluster, a message server); code with the
     connection reference and secret names, and what Archimancy still manages (for example migrations) and what
     it leaves alone. If a capability cannot connect to an existing service yet, say so.
5. **Customize it:** settings; swapping one provider (for example the event log); adding a profile fragment;
   secret and configuration references. Each with code.
6. **What gets created:** processes or containers, cluster resources and cloud services. AWS pages include a
   short cost note.
7. **Guarantees and limits:** compared with the other runtimes, linking the guarantees matrix.
8. **Lifecycle:** Local: start, stop, reopen, discard. Cloud: plan, apply, upgrade, destroy. Say what data
   survives each.
9. **Related runtimes.**

### How-to

Used by Develop, Deploy, Operate, Test and Extend pages.

- The title is the goal ("Deploy to AWS EKS").
- Order: a one-line goal; prerequisites; `Steps` with commands and expected output; how to check it worked; the
  three most common failures with their diagnostic codes and fixes; next pages.
- Assume the reader knows the concepts; link rather than explain. 400–1200 words.

### Agents

Written for two readers: the person setting up and the agent.

- **Build with your agent:** the exact prompt in a copyable block and what the agent should do first.
- **Install the skill:** `Tabs` for Claude Code, Cursor, Codex and a generic option, each with the exact
  command and how to check the skill loaded.
- **llms.txt:** the files, their format, and when to use the short or the full one.
- **Rules:** numbered rules, each with a do and don't code pair, generated from the authoring skill's rules so
  the two cannot drift.

### Reference

- **Hand-written** (CLI, configuration, glossary, changelog): complete and without narrative. Every entry has a
  synopsis, an options table, exit codes where they apply, and one example. Sort alphabetically or by command.
- **Generated** (packages, diagnostics, provider catalog): never edited by hand. The page says it is generated
  and names its generator; the brief lives in the generator.

### About

- **Built on:** two sections. First and most prominent, **Runtime infrastructure**: featured technologies as
  cards, in this order: Rivet, PostgreSQL with CloudNativePG (CNPG), NATS JetStream, Ory, Kubernetes, DuckDB and
  AWS; then the other runtime technologies. Second, **Built with**: Alchemy v2, TypeKro, Biomancy and the other
  libraries and tools. Generate both lists from the real dependencies, with links and licenses.
- **Project status:** what each maturity label promises.
- **Contribute to Archimancy:** developing Archimancy itself, from clone to pull request.
- **License and security:** short; link `SECURITY.md`.
