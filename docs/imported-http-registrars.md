# HTTP routes on imported registrars

A module can export `const http = application.http('entries')` and let later
application stages import that registrar to add typed POST or webhook routes.
Compiler discovery follows statically resolvable local named imports and named
re-exports to the registrar declaration. The route's authorization and handler
callbacks receive the same dependency metadata as routes declared beside the
registrar. This includes the owning workflow handle for `start` and `attach`.

Previously, only inline or same-file registrar declarations received that
instrumentation. A route could compile with an unresolved workflow name and then
fail at execution. The compiler now reuses its local callback provenance resolver;
it does not evaluate imported modules to identify registrars and does not classify
an unrelated object by its `post` method alone.

Dynamic registrar factories, package-level aliases and namespace imports are not
newly supported by this change. Generated routes must be rebuilt from the source
repair. There is no stored-state or protocol migration. Compiler regressions cover
named import aliases, named re-exports and unrelated objects. Actual packaged
workflow start/observation remains a separate acceptance requirement.
