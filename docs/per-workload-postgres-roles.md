# Per-workload PostgreSQL roles (design note)

Status: verified on real Local. The EKS product compiler uses the same
access calculation when it selects each workload's projected connection
Secret. EKS staging qualification remains open.

The shared EKS platform declares the environment's owner, runtime and
provisioner roles and its databases through CloudNativePG. The product plan
projects one credential per workload role through External Secrets. The
product Jobs use the framework's role and grant scripts. Apply order must
place database migrations before grants and workload startup. Choose
`queries: 'anonymous'` in an HTTP layout partition to select the gateway's
explicitly anonymous query operations from the application graph.

What exists: the compiler infers each Local workload connection's `tables` and
`deferredStores`; the Local environment issues one retained login role per
workload and database; the privileged setup's `archimancy.workload-roles` step
and sync create the roles before migrations; `Archimancy.Local.PostgresWorkloadGrants`
grants exactly the tables after migrations and checks each role. Runtime secret
writers and readers get the vault tables, a read of the request table and only
their own request function (`archimancy_runtime_secret_request` for writers,
`archimancy_runtime_secret_complete` for the custodian); the vault only checks
that its migrated tables exist. Schedule workloads get the schedule state and
occurrence tables, stream processors their checkpoint, dead-letter and
batch-group tables; those stores also only check their migrated tables. A
search query's workloads (its gateway and search projection worker) read the
index's source models and write the four search tables in each schema their
PostgreSQL search provider may select; the framework migration creates those
tables (`postgresSearchSchemaStatements`) and the search runtime only checks
them (`SEARCH_SCHEMA_MISSING` otherwise). Framework tables follow placement
too: a query-only gateway (no commands, subscriptions or actor queries, such
as a layout's gateway partition) gets only the authority, catalog and
observation tables and column SELECT on the change index columns its cursor
and subscriptions read (`sequence`, `model`, `operation`, `context_digest`,
`recorded_at`; a search query's gateway reads the whole index and its commit
frontier), and no model history, transitions, command inbox, results,
admissions or outbox; every other workload keeps the full framework set.
A table access may name `columns` (read only), granted as column SELECT with
no table privilege. Every workload role holds CONNECT
on its database by its own grant. List an
application's remaining deferred stores from a compile output with
`scripts/list-deferred-stores.mjs` (or `DEFERRED_STORES=1` on
`scripts/consumer-compile-gate.sh`). In this release the runtime role keeps
owning the tables, and a workload whose store still creates its schema at
startup keeps the runtime role (named at readiness as
`POSTGRES_WORKLOAD_ROLE_DEFERRED`).

Every granted table must exist after migrations. Local admission refuses a
native model whose table no migration in its set creates
(`APPLICATION_MODEL_TABLE_NOT_MIGRATED`, naming the model and table), and a
model whose columns the migrations do not leave, or whose nullable column they
leave `NOT NULL` (`APPLICATION_MODEL_COLUMNS_NOT_MIGRATED`, naming each column).
That is how a package's model table change (for example
`@archimancy/approvals`) reaches a consumer: its next admission refuses until the
consumer generates and commits the migration. The check follows `CREATE TABLE`
column lists, `CREATE [MATERIALIZED] VIEW`, `DROP TABLE` and `ALTER TABLE`
renames, `ADD`/`DROP`/`RENAME COLUMN` and `SET`/`DROP NOT NULL` in the SQL
without running it. If a table is still
missing at grant time, the grants step checks each declared table on its own
script line first and refuses with `LOCAL_POSTGRES_WORKLOAD_GRANT_TABLE_MISSING:table=<schema.table>`
(psql reports `action=apply-workload-grants`, SQLSTATE 42P01), before it
grants anything.

Role names. PostgreSQL roles are server-wide, so every name carries the
application and its environment (on Local, the profile):
`applicationPostgresRoleNames(application, environment)` gives the owner role
`archimancy_o_<digest>` and the runtime role `archimancy_r_<digest>`, and
`applicationPostgresWorkloadRoleName(application, environment, workload,
database)` gives `archimancy_w_<digest>`. Two applications, or two environments
of one application, can share a server. A fresh Local database's bootstrap
script creates the namespaced runtime role and records it; a retained database
created before namespacing keeps its `archimancy_runtime` login role (read from
its bootstrap script), and the privileged setup renames its old
`archimancy_owner` to the namespaced owner. Its old workload roles are dropped by
the per-application sync and recreated under the new names.

## Problem

Every workload connected to an application database as the one runtime role.
Any workload could therefore read or write any table in that database, although the compiler knows exactly which models, queries, streams
and framework stores each workload uses. RBAC and IAM are already inferred per
workload; database access is the gap.

## Design

- **One login role per workload connection consumer.** For each workload and
  database it connects to, the deployment creates a login role, for example
  `archimancy_w_<digest>` (a digest of application, workload identity and
  database binding, so names stay short and stable). Each role gets its own
  generated password, delivered only to that workload, as connection URLs are
  today.
- **Grants inferred from declared access.** The compiler already records each
  workload's database consumers (`databaseConsumerNodeIds`: models, queries,
  streams, schedules, private provider slots, runtime secret slots). From them:
  - a query or projection read: `SELECT` on the tables of the models it reads;
  - a model command or task that writes: `SELECT, INSERT, UPDATE, DELETE` on
    the model's tables, and `USAGE` on their sequences;
  - framework stores (sagas, schedules, task and idempotency records, runtime
    secret generations): the framework tables that store uses;
  - private provider slots: the provider's own schema only.
  Nothing is granted to `PUBLIC`. RLS policies keep applying; no role gets
  `BYPASSRLS`.
- **Object ownership.** Application and framework tables move from the runtime
  role to a NOLOGIN owner role (the privileged setup's `archimancy_owner`, or a
  per-application owner). Migrations run as that owner. Workload roles own
  nothing, so they cannot change schemas or grants.
- **Where it runs.** As a new component of the versioned privileged setup
  (`@archimancy/operations/postgres-privileged-setup`). Roles and grants are sync
  statements computed from the workload contract: create missing roles, set
  passwords, grant exactly the computed set, revoke anything else, and drop
  roles of removed workloads. The ownership move is a numbered step, so
  existing volumes migrate once. Local runs it in the existing
  `Archimancy.Local.PostgresPrivilegedSetup` resource; a cluster runs the same
  script from the privileged migration Job, with workload passwords in
  per-workload Secrets.
- **Readiness.** Each workload's readiness checks its own role flags (as the
  runtime role check does now) and that it holds no grants beyond its set.

## Migration of existing databases

1. Privileged setup step: create the owner role, transfer ownership of
   application and framework objects from `archimancy_runtime` to it, and grant
   `archimancy_runtime` the union of all workloads' grants, so nothing breaks.
2. Deployments then issue per-workload roles and URLs. Once every workload
   uses its own role, a later step removes `archimancy_runtime`'s grants and
   finally the role.

## Open points

- Framework stores shared by several workloads (task records, idempotency)
  may need row-level policies by workload, not just table grants.
- The lakehouse adapter and the signal store still create their tables at
  startup (deferred stores `lakehouse` and `signal-store`); they need to move
  that DDL into migrations first, as search did.
- Tests: a workload role cannot read an undeclared model's table, cannot run
  DDL, and a removed workload's role is dropped; on Local and with the cluster
  Job.
