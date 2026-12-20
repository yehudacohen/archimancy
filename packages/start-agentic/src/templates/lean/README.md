# archimancy-template-project

An Archimancy application on the official TanStack Start file-router scaffold.
Everything in `src/` is ordinary application-owned TypeScript. The maintained
`@archimancy/*` packages provide the identity, database, workflow, event, object,
AI, authority and deployment contracts.

## First working loop

```sh
bun run check
bun run doctor       # read-only project, environment-name, and cluster checks
bun run deploy       # requires package.json archimancy.context or --context
bun run dev          # web-only process
bun run dev:cluster  # credential-free Starter + in-cluster Vite hot reload
bun run status
bun run destroy
```

## Modules

This application carries only the Agentic Start modules it selected. The
selection is the `modules` list in the tracked `.archimancy-start.json`.

To add a module, add its id to `modules` and run:

```sh
archimancy start update --check   # preview files, packages and tables
archimancy start update --apply   # write the module and its migration
bun install && bun run generate-routes
```

A module that owns tables gets an ordinary forward Drizzle migration in
`drizzle/`. Removing a module deletes its unchanged source, routes and tests.
Its tables stay, and its schema file stays in `src/database-schema.ts`, until a
data disposition for that module is recorded in `dataDispositions`. Only then
does the update write the migration that drops them. A `verified-empty`
disposition adds a guard migration that refuses the drop while any row remains.

`src/application.ts`, `src/database-schema.ts` and `src/navigation.ts` are
rendered from the selection. Put your own exports, tables and navigation in
`src/product.ts`, `src/product-schema.ts` and `src/product-navigation.ts`;
the rendered files re-export them, so module changes never touch your code.

## Presets

The full product and research applications remain available at creation:
`bun create archimancy <name> --example product` or `--example research`.
