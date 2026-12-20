# Generated query SQL boundary (source preparation)

The internal `closed-query-client.ts` adapter prepares a narrow PostgreSQL port
for generated queries. It keeps the established SQL and schema-preserving Drizzle
methods; it does not expose native driver file, reservation, subscription or
prepared-transaction methods. The existing general SQL factories are unchanged.

Real Drizzle databases, sessions, builders and transactions receive only a frozen
facade. Root transactions and nested savepoints create recursively scoped facades;
a callback cannot borrow the native transaction. Pending queries are lazy,
single-execution thenables with private state and object/array result modes.
Their handler, canceller and native connection state are not exposed. A transaction
or pending query used after its callback ends refuses before another wire call.
The stable SQL `json()` port encodes values under Drizzle's transparent serializer
policy and preserves native SQL-null handling. A real-driver constructor/serializer
probe checks the parameter bytes without connecting. The stable SQL port preserves the exact provider error; Drizzle retains its normal
error wrapper and original cause. End forwards to the owning root client.

The first tests use actual Drizzle classes over an inert provider port. They
exercise object and selected-column row mapping, parameter-array capture, JSON
encoding, transactions/savepoints, error propagation, lazy execution, escaped
handles and scope expiry. Counterfactual raw-client, raw-query, raw-transaction,
missing-scope and replaced-error implementations fail the regressions. They do
not qualify real PostgreSQL transaction, cancellation, parser or network behavior.

This is not a general JavaScript sandbox, a proof about arbitrary provider objects,
or an immutable execution/resolver witness. Provider rows/errors remain data under
the admitted provider contract. No runtime reuse authority comes from this adapter
alone. Compiler resolver integration, actual emitted bundle/Worker qualification,
real PostgreSQL parity and same-controller response/PID gates remain required.


## Compiler dependency instance and first producer scope

`@archimancy/runtime-postgres/query-runtime` is a preview runtime seam for the
maintained basic Local query producer. It owns an explicit URL connection and
retains Drizzle's temporal/JSON codec policy inside the native root. Exact
single-element host/port arrays preserve IPv4, IPv6 and DNS selection through
the native parser; a constructor-only regression checks this without connecting. The compiler
resolves this exact factory before giving only its postgres dependency a private
namespace. Relative provider modules must stay within that resolved source root;
new bare dependencies, native assets, escapes and oversized/changed reads refuse.
The source is loaded unchanged. Only the filesystem dependency becomes a deny
port: callback reads reject asynchronously and promise reads reject, without
reading or printing their path. Ordinary application or raw-driver imports keep
normal resolution; their real filesystem imports still prevent reuse. This is
capability removal, not a filesystem allowance or a fork of the upstream client.

The first producer scope excludes commands, subscriptions, actors, search,
projections, Kubernetes queries and private identity construction. Those consumers
and other workload kinds keep their existing SQL path. The normal query runtime
can use this adapter even while process reuse is off; default-off refers to the
M2 reuse policy, not a claim that emitted SQL code is byte-identical. Neither this
source integration nor a deny-port callback test qualifies an actual emitted
resolver closure. Build/real-Worker, real PostgreSQL and live response/PID gates
must run before a release claims that capability.
