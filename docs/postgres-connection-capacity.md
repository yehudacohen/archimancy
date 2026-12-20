# Explicit PostgreSQL connection capacity

Owned `TransactionalDatabase.postgres` and `Database.postgres` providers accept
`maxConnections`, an integer from 4 through 262143. Omission preserves the selected
PostgreSQL implementation's default. This is the server startup setting, not a
client pool size or a throughput guarantee.

```ts
Database.postgres({ name: 'primary', maxConnections: 256 });
```

`agenticProfilesWith({ managedDatabaseMaxConnections: 256 })` carries the same
intent through Starter, Developer and Dedicated compatibility/assembly profiles.
It leaves external database ownership untouched. Applications may bind this
option to a validated installation field; capacity is not a product-domain rule.

The local target projects the value into the owned PostgreSQL container command.
Graph-owned and direct-provisioned CloudNativePG specifications project the same
value to `postgresql.parameters.max_connections`. The direct deployment compiler
validates materialized values independently of the authoring constructor.
Externally owned servers cannot be reconfigured by this option.

A change requires a PostgreSQL restart and does not delete retained data. Runtime
roles remain restricted; extra connection capacity does not grant superuser or
RLS bypass privileges. The lower bound retains room for PostgreSQL's default
three superuser recovery slots.

Size capacity from actual concurrently running services, their pools, listeners,
administrative/recovery reservations and available resources. Many independently
generated workers can exhaust the default server limit even without customer
traffic. A larger number is not a substitute for pool reuse, bounded concurrency,
backpressure or load testing. Record observed peak usage and requalify restart and
the original customer journey on the installed artifact.

## Client pools

Every process leases one shared pool per database URL. Commands, tasks, authority,
feeds, streams, signals, queries, stores, providers and tool servers in the process
all use it, so a process holds at most its pool ceiling instead of the sum of every
subsystem's own pool. A Drizzle client leases a relational view of the same pool:
Drizzle installs its own value codecs on the client it wraps, and the view's
queries carry those codecs themselves, so they share the pool's connections and
never change what a raw SQL query returns. The pool's LISTEN connection and a
dedicated channel listener are the only other connections a process opens to a
database; advisory locks are transaction-scoped.

The ceiling comes from `ARCHIMANCY_POSTGRES_POOL_MAX` (2 through 64; default 8). The
compiler sets it on workflow workers to `taskSlots + durableSlots + 2` and on
command processors to `concurrency + 2`, from 2 up to 16. Idle connections close
after 30 seconds and every connection is recycled after 30 minutes. The driver
hands out the most recently used idle connection, so steady light traffic keeps
one connection warm and the extra connections a burst opened close: a quiet
process holds none. Both behaviors come from a postgres.js patch Archimancy owns.
A generated runtime bundles the application's installed copy of the driver and
applies that patch to the files it bundles, so every workload runs it whatever
the application's lockfile declares.

## Pooling on the shared EKS server

The EKS platform puts one CloudNativePG `Pooler` (PgBouncer, transaction mode) in front of
the shared server once it has product databases. It is sized once from the server's
`max_connections`, not per caller: the connections that direct access can hold (three
superuser slots, each environment's provisioner role, each shared installation, and five per
product database for migrations and the runtime role) are subtracted, and the rest is divided
over the pooler's instances (default 2, `postgres.pooler.instances`) and the product databases.
That share is PgBouncer's `max_db_connections`, so the pooler as a whole can never hold more
server connections than the budget, however many pods and client connections there are. The
platform publishes the resulting per-database cap as `services.postgres.pooler`.

A product database's workload roles connect through the pooler by default
(`databases[].pooling: 'transaction'`); their connection Secret points at the pooler's Service
and each role's `CONNECTION LIMIT` is the pooler's cap for the database. The runtime role (used
by migrations and stores that create their schema at startup) and the role and grant setup Jobs
always connect directly to the server's `-rw` Service. A database whose workloads need session
features (LISTEN/NOTIFY, session-level advisory locks, `SET`) declares `pooling: 'session'` and
its workloads connect directly, sized as below. The runtime already works through a
transaction-mode pooler: it disables prepared statements, takes only transaction-scoped
advisory locks and sets `set_config(..., true)` per transaction. Its LISTEN wakeups cannot work
on such a connection, so a process told by the deployment (`ARCHIMANCY_POSTGRES_POOLING=transaction`)
uses adaptive idle polling instead of opening a listener that would never be notified.

## Connection limits and budget on a shared server

On the EKS product profile a workload on a directly connected (`session`) database gets a login
role `CONNECTION LIMIT` equal to the most connections its pods can hold: a pooled database's
roles instead share the pooler's cap, which counts once against the budget below. For a direct
workload, for each container that reads a product database Secret, its pool ceiling plus two dedicated connections, times
the most pods the workload scales to (its replicas, or its autoscaler's maximum)
plus its rollout surge (the Deployment's `maxSurge`, 25% by default; none for
`Recreate`, StatefulSets and Jobs). A workload that saturates its pools then fails
on its own role instead of taking connection slots from other workloads. a `CONNECTION LIMIT`
equal to the most connections its pods can hold: for every container that reads
a product database Secret, its pool ceiling plus two dedicated connections, times
the most pods the workload scales to (its replicas, or its autoscaler's maximum)
plus its rollout surge (the Deployment's `maxSurge`, 25% by default; none for
`Recreate`, StatefulSets and Jobs). A workload that saturates its pools then fails
on its own role instead of taking connection slots from other workloads.

A product may declare `quota.databaseConnections`, the most connections it may hold
to the shared server across its databases. The plan adds every direct workload role's
limit, the pooler's cap for each pooled database, and the ceiling of each workload still on the runtime role, and refuses a
plan over the budget with `PRODUCT_DATABASE_CONNECTION_BUDGET_EXCEEDED`, naming the
five largest consumers. Lower a workload's slots, concurrency or replicas to fit.

PostgreSQL allocates resources, including shared memory, based on this setting:
[PostgreSQL 17 connection settings](https://www.postgresql.org/docs/17/runtime-config-connection.html).

The owned PostgreSQL regression consumes the compiled local container command,
holds 105 distinct restricted sessions under a 128-connection limit, and verifies
the setting and retained rows after restart. It removes only its test container.
This is server capacity evidence, not a downstream workload or throughput claim.
The downstream workload must still be requalified after choosing its capacity.
