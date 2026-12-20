# Editorial Posts

A self-contained `v0.1.0` Archimancy application showing the complete editorial review and live timeline pipeline:

1. **Authoritative model (`src/schema.ts`, `src/domain.ts`)** — `Post` backed by Drizzle (`@archimancy/archimancy/drizzle`) with a committed migration (`drizzle/0000_init.sql`) and a transactional `Post.update.beforeCommit` outbox boundary that emits `PostPublished` atomically when a post transitions to `published`.
2. **Human-in-the-loop durable workflow (`src/workflow.ts`)** — `PostReview` workflow signal, `ReviewRequests` SSE subscription for editors, `EditorialWorker` service identity with `[Post.update.all()]` authority, `ReviewAndPublish` durable workflow with `expiresIn: '24h'` handling `approve`, `reject`, and `expired`, and `Post.on.create` triggering one idempotent review run per post.
3. **Streams, projections, and bounded views (`src/domain.ts`)** — `PublishedPosts` durable stream, `HomeTimeline` generation-scoped online projection (`.project`, `.rebuildFrom`, `.retain`), `PublishingAnalytics` append-only analytical projection, and `PostHomeTimeline` authorized view with explicit row/byte/timeout budgets.
4. **Live TanStack Start UI (`src/routes/`)** — `ArchimancyProvider`, SSR `loader: () => timeline.snapshot()`, live `timeline.useQuery()`, and `Post.create.useMutation()`.
5. **Infrastructure profiles (`src/environments.ts`)** — Both `defineEnvironments(...)` (`local` on Docker PostgreSQL + Rivet, `production` on AWS EKS) and an explicit `application.profile('custom-k8s', ...)` profile using Rivet, Valkey `IndexStore`, and `Analytics.postgres(...)`.

## Verify

```sh
bun run --cwd examples/editorial-posts typecheck
bun run --cwd examples/editorial-posts test
```

## Run locally

```sh
bun run --cwd examples/editorial-posts dev
```
