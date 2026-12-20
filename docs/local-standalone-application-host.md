# Local standalone application host

An explicit `ApplicationHost.managed(...)` provider in a local compilation can
serve an API application without requiring a Vite/Start web artifact. The compiler
bundles the existing application Fetch gateway with the maintained
`@hono/node-server` adapter. The compiler owns this dependency; applications do not
need to install a second HTTP framework.

The build manifest records `spec.applicationHost.localRuntime = { source, digest }`
alongside the host node ID and framework credential dependencies. The local CLI
must validate the artifact path and digest and launch it through the existing
supervisor web command. It is one application host, not another runtime worker.
Existing Vite/Start builds retain their web command and do not receive this fallback.

The process requires explicitly allocated loopback `HOST` and `PORT`. It exposes
`/-/healthz` for supervisor liveness and preserves the Fetch gateway's
`/__archimancy/v1/healthz` and `readyz` behavior. Application requests, identity
admission and remote workload forwarding continue through the maintained gateway.
The local supervisor supplies `HOST=127.0.0.1` and its allocated `PORT` explicitly,
including on the `aws-local` target. `HOST` is a supervisor-owned listener setting;
a provider binding cannot replace it with a wildcard or external address. Other
declared provider settings remain intact.
SIGTERM/SIGINT stop new admission, drain connections, close gateway resources and
bound shutdown to ten seconds. The host does not embed another local scheduler.
After requests drain and gateway disposal finishes, the supervisor-owned executable
terminates even if a provider client retains background sockets or timers. This
does not imply every provider has a complete explicit disposal implementation.

This change supplies the local executable host artifact. It does not qualify
database-backed application execution, real session configuration, authority
projection, restart retention or deployment. Those require the packaged starter
campaign. Kubernetes API-only host emission remains separate; the existing
Kubernetes emitter still consumes a web artifact.

Local development resolves the package/project root independently of `scripts.build`.
Its compiler-emitted API executable needs no dummy application build script.
The same root is retained across source reloads. Web applications continue to use
their configured dev command and generated host assets; production deployment
build requirements are separate.
