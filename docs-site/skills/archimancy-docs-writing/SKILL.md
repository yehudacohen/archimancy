---
name: archimancy-docs-writing
description: Write or rework a page of the Archimancy documentation site (docs-site) to the house rules, verified against source and real runs. Use for any change under docs-site/src/content/docs or docs-site/examples.
---

# Writing Archimancy documentation

The rules are in [`docs-site/GUIDELINES.md`](../../GUIDELINES.md). This skill is the working method that
produces pages that meet them. Read the guidelines first; they win where the two disagree.

## The bar

Three pages set the standard. Before writing, read the one closest to your page type:

| Page type | Exemplar |
|---|---|
| Start here, tutorial, how-to | [`learn/start-here/quickstart.mdx`](../../src/content/docs/learn/start-here/quickstart.mdx) |
| Building block, concept | [`building-blocks/behavior/workflows.mdx`](../../src/content/docs/building-blocks/behavior/workflows.mdx) |
| Runtime, reference | [`runtimes/local.mdx`](../../src/content/docs/runtimes/local.mdx) |

What they have in common:

- **The same story.** Every page serves one program, many processes, your infrastructure, in the words of
  [The story every page tells](../../GUIDELINES.md#the-story-every-page-tells). Connect where the content
  already does; never paste the slogan.
- **The promise first.** One sentence says what the reader can do after this page. Code comes before
  explanation.
- **Real output.** Every command is followed by what it printed on a real run, trimmed but never invented.
- **One running example.** The support inbox (`Ticket`, `Message`, `Customer`, `Team`), so readers meet the same
  names everywhere.
- **Guarantees as behavior.** An "If ___ fails → you see ___ → do ___" table and a numbered trace of one failure,
  not vocabulary.
- **Tables for parallel facts only.** Options, providers, failure modes. Reasoning stays in prose.
- **Honest providers.** Each provider tab says what that provider adds and what it does not do.

## Method

1. **Read the brief.** The stub's "Page brief" note names the type, what to cover, and the files to read first.
2. **Find the truth in source.** Grep `packages/*/src` for every API, option and default you will mention. Check
   names against `packages/dev/skills/archimancy-authoring-review/references/public-surface-map.md`. Treat
   `docs/*.md` as possibly stale; source wins.
3. **Write the example first.** Put a complete program in `docs-site/examples/<page-path>/` and run
   `bun run --cwd docs-site check:examples`. Import it into the page with `?raw` and render it with `Code`.
   From `src/content/docs/<a>/<b>/<page>.mdx` the path is `../../../../../examples/...` (one `../` per folder
   up to `docs-site`).
4. **Run what you show.** Cheap, local commands only (`archimancy --help`, `explain()`, `dev --admit-only`). When a
   run needs Docker or the network, ask the lead for real output instead of guessing.
5. **When something does not work, report it; do not caveat it.** The docs are how Archimancy gets hardened. A
   missing feature, a wrong default or a confusing message is a framework fix, not a sentence on the page.
   Document only what works today. Where it does not, leave a `{/* GAP: ... */}` MDX comment at that spot and
   list the gap in your report; the lead fixes the framework and finishes the section. Use a maturity label
   only for genuinely roadmap-scale features.
6. **Check before handing back.** Examples pass `check:examples`; the page compiles as MDX; every link points to
   a page that exists under `src/content/docs` (absolute root paths such as `/learn/...`); no word from the
   "never on a page" list; the brief note is gone.

## Never on a page

- Products, packages or customers outside the public `@archimancy/*` packages. The private-names check runs on
  every branch.
- Maintainer vocabulary and history: RFP names, branch names, "cohort", "fenced", "receipt", "v0.8 baseline".
- "simply", "just", "easily", "blazing", "seamless".

## Report

End with, per page: path, word count, examples added, what you could not verify, and each framework issue
(file, symptom, suggested fix).
