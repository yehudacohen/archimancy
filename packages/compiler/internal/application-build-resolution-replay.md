# Unselected owned resolver replay Source

This implementation remains outside publishable src/exports/default callers.
It uses the existing genuine compiler-owned context and calls PluginBuild.resolve
only during that context's tracked rebuild onStart. The callback is not returned
or used outside the operation. The whole one-shot function awaits disposal before
recording successful resolution DATA. No app entry or output is evaluated; an
empty fixed internal stdin drives callbacks with write:false.

Actual Native semantics/equivalence remain unqualified. Fresh options/plugins
must come from the current owning emitter and preserve actual resolver policy;
private query DATA is never a read grant. The enclosing compiler retains its
original deadline/watchdog, privacy/Source policy, API/unit and process custody.

This does not capture actual build-consumed outcomes, compare them to replay,
issue resolutionsClosed/configurationClosed/pluginLoadsClosed or a cache hit,
persist a private graph, relocate outputs, implement surgical emission, or wire
the outer Alchemy resource/normal CLI. Those remain concrete adapter work.
