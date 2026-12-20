# PostgreSQL migration failure diagnostics

The existing convergence engine passes the exact selected planner action to
its existing psql adapter: source supplement, exact adoption record, framework
or after-framework. A failure retains that fixed action, the existing process
exit/signal and stderr byte count, and a bounded SQLSTATE-only observation.
The existing source-registered failure diagnostic also carries the closed
migration observation, actual close code/signal and fixed process-exit,
executable-unavailable, stdin or early-exit reason through normal operation/
retirement reaggregation. No created-child close is invented for spawn failure.
No source SQL, connection, credential, table/column name, server message or
error context is retained in this diagnostic.

Both host and owned-container psql use fixed LC_ALL=C, VERBOSITY=sqlstate
and SHOW_CONTEXT=never.
The projector examines at most 65,536 stderr bytes and one 256-byte ASCII line
at a time. Only an exact ERROR/FATAL/PANIC SQLSTATE line in the existing startup
PostgreSQL-class policy, optionally prefixed with psql's fixed stdin line
location, is admitted. Missing, conflicting,
over-limit or nonmatching output reports unknown. The code is diagnostic
output, not authority or unique cause: an authored server exception can choose
a SQLSTATE. Observations do not grant access or change migration planning.

The existing restricted connection, stdin-only SQL, ON_ERROR_STOP, lease,
current-source and credential binding, and awaited child-close contracts stay
unchanged. A signal request still does not prove retirement. Stream failures
remain pending until close; a late code can be projected then. A successful
process with finished input is not failed merely because stderr looks like an
error. Drizzle driver failures and pre-execution guards retain their existing
contracts; this is the four-action psql diagnostic seam.

PostgreSQL documents [psql verbosity and exit codes](https://www.postgresql.org/docs/15/app-psql.html).
A script exit 3 is not a SQLSTATE. New source diagnostics cannot reconstruct a
past stderr body or prove a past failed statement. Source regression checks,
artifact adoption and any future selected execution remain separate.
