# Service identity captures in native queries

A query authorizer may capture a literal `application.serviceIdentity('worker')`
declaration and compare its identity with the admitted caller. Generated query
workers must not reconstruct that authoring declaration: application setup is not
available in the query callback module.

The compiler resolves the literal service subject to exactly one service identity
in the graph authority manifest and emits a frozen object containing its frozen
identity reference. This provides identity comparison data only; it creates no
grant and exposes no authoring `can` method. Query policy, current service grants
and database scope checks still apply independently.

An unresolved or ambiguous identity fails compilation. This lowering covers the
captured module-local literal declaration; arbitrary factories and imported
application facades are not newly supported by this repair. Emitted-module tests
exercise identity matching, immutability and missing-manifest rejection. The
packaged real gateway and workflow/database campaign remain required.
