# RFP: Archimancy v0.7 — MCP Transport and External Tools

**Status:** Accepted v0.7 contract; implementation evidence remains governed by the release scorecard

**Charter:** [`charter-v07-agentic-platform.md`](charter-v07-agentic-platform.md)

**Depends on:** Typed operation authority, canonical principal admission, the external identity/OAuth RFP,
HTTP hosting, profile DI, and optional Envoy AI Gateway

**Unblocks:** Protected application MCP, external tool consumption, agentic interoperability, and the
Agentic Start MCP operations experience

## Purpose

Expose existing Archimancy operations through MCP and consume external MCP servers without creating a
parallel handler, permission, principal, operation, or tool registry. MCP is a transport and external
capability boundary. It never becomes canonical application authority or AI workflow orchestration.

## Protocol baseline

The server serves two wire eras on one Streamable HTTP endpoint:

- **`2026-07-28`, preferred.** Stateless: no `initialize`, no `Mcp-Session-Id`. Every request carries
  `io.modelcontextprotocol/protocolVersion`, `clientInfo` and `clientCapabilities` in `_meta`, and the
  `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, which must match the body (otherwise
  `400` with `HeaderMismatch` `-32020`). An unsupported version gets `400` with
  `UnsupportedProtocolVersion` `-32022` listing `["2026-07-28", "2025-11-25"]`. Results carry
  `resultType: "complete"` and `io.modelcontextprotocol/serverInfo`; `server/discover` and `tools/list`
  carry `ttlMs` and `cacheScope`. Spec: [versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning),
  [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http),
  [server/discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover),
  [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools).
- **`2025-11-25`, compatibility.** `initialize` is answered without minting a session (the 2025-11-25
  transport makes sessions optional), so legacy clients run statelessly too. `GET` and `DELETE` on the
  endpoint return `405`.

The era is chosen per request: modern `_meta` selects 2026-07-28, `initialize` or a header-only request
selects 2025-11-25. Subscriptions (`subscriptions/listen`) are not offered yet; `capabilities.tools.listChanged`
is `false`. The reference client for both eras is `@modelcontextprotocol/client@2.4.0`.
The outbound external-server client (`application.mcp.client`) still speaks 2025-11-25 only.

Extensions are selected explicitly. Machine-to-machine client credentials use the reviewed client
credentials authorization extension rather than an implicit core guarantee.

## Anonymous callers

Authorization is optional in MCP. A request without an `Authorization` header is anonymous. It can
discover the server and list and call only tools whose operation is a public query declared with
`.public({ anonymous: true })`; other tools answer `401` with the `WWW-Authenticate` challenge. A
presented credential that fails admission is always `401` and never falls back to anonymous. A server
with no anonymous-capable tool requires a credential on every request.

The MCP server never authorizes an anonymous principal itself. It sends the owning placement a signed
anonymous-query request (`archimancy.internalAnonymousQuery/v1alpha1`) that names the operation, input
digest, audience and transport but no principal. The placement's gateway performs canonical anonymous
admission (`admitAnonymousQuery`, `authorizeAnonymousQuery` with `transport: "mcp"`), so the operation's
own opt-in and declared transports bound what anonymous callers reach.

## Discovery documents

The server publishes a Server Card at `<endpoint>/server-card` (`application/mcp-server-card+json`,
schema `https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json`) and an AI Catalog
entry at `/.well-known/ai-catalog.json` (`application/ai-catalog+json`), per the
[Server Card extension](https://modelcontextprotocol.io/seps/2127-mcp-server-cards). Cards carry identity,
endpoint and protocol versions only. Tools are annotated from their operation kind: queries are
`readOnlyHint: true`; updates and deletes are `destructiveHint: true`; tasks and workflows are
`openWorldHint: true`. Publishing a card to a public registry is a human publication decision.

## Required developer experience

Expose existing operations:

```ts
application.mcp("research", {
  tools: [
    EvidenceSearch.search,
    Source.observe,
    Permission.create,
    Grant.request,
  ],
});
```

Consume an external server through a bounded provider capability:

```ts
const RetrievalTools = application.mcp.client("retrieval", {
  server: RetrievalServer,
  tools: ["fetch", "screenshot"],
  audience: "https://retrieval.example.com/mcp",
  credentials: RetrievalCredentials,
  timeout: "30s",
  concurrency: 8,
  maximumResponseBytes: 10_000_000,
});
```

MCP exposure reuses operation schemas, authority, target scope, idempotency, durable results, errors, and
audit. It does not wrap the operation in an MCP-only function.

The original operation retains its one executable closure and provider-native target. Exposing
`Source.observe` does not copy its handler, translate its relational/CRD target into an MCP model, or
register a second tool implementation. The MCP adapter validates and admits the transport, then invokes
that exact operation handle.

## Owned contracts

This RFP owns:

- MCP server discovery, initialization, transport, tools, cancellation, progress, and errors;
- MCP client connections, discovery policy, allowlists, catalog-revision resolution and collision
  handling;
- HTTP authorization metadata and protocol negotiation;
- OAuth resource/audience binding, PKCE, refresh, revocation, and token-storage requirements at the MCP
  transport boundary;
- selected MCP authorization extensions;
- external MCP trust, schema, egress, credential, size, time, concurrency, and audit policy;
- optional Envoy `MCPRoute` lowering and defense-in-depth enforcement.

It does not own:

- canonical principals, permissions, grants, approvals, or outcomes;
- authentication-provider flows or OAuth server implementation;
- application operation handlers or schemas;
- AI orchestration;
- token passthrough.

## Principal and authority seam

The operation-authority RFP owns canonical `Principal` and `IdentityReference`. The identity/OAuth RFP
authenticates credentials and provider sessions. MCP admits the transport request into that same
principal contract and then invokes the existing operation-authority boundary.

The canonical principal admitted at the MCP boundary retains the server's canonical OAuth
protected-resource URI as its audience. The application name identifies the owning operation
catalog; it is not substituted for the MCP recipient. Server admission,
placement authorization and the signed authorization receipt use the same resource audience.
Compiler-issued internal placement bindings allow that declared audience, and the owning workload
consumes the verified receipt through its internal-invocation path rather than running ordinary HTTP
credential admission again. Wrong resource/audience still refuses, and a valid token or scope never
supplies an application grant by itself.

An inbound MCP token never directly becomes a grant and never becomes a downstream provider token.
Authentication, transport admission, tool visibility, application authorization, and downstream
credential acquisition are distinct decisions.

## MCP server authorization

Protected servers can declare `access.roles` and `access.maximumTokenLifetimeSeconds`. The listener checks verified OAuth issue and expiry times, and checks every declared role against the current admitted principal when listing or calling tools. An application can set `access.withoutOAuth: 'omit'` to omit the listener from profiles without a supported OAuth issuer. Protected calls register a durable attempt before dispatch and record the result with the same correlation ID.

HTTP MCP servers implement:

- Protected Resource Metadata;
- `WWW-Authenticate` discovery;
- authorization-server metadata and OIDC discovery handling;
- canonical resource indicators in authorization and token requests;
- audience/resource validation;
- PKCE for public authorization-code clients;
- short-lived access tokens and refresh-token rotation where applicable;
- incremental-scope challenge behavior for the pinned protocol revision;
- revocation and stale-token rejection.

Scopes are per tool. A tool declares `scopes` in `application.mcp(..., { tools: [{ operation, scopes }] })`;
otherwise it requires the server's default `scopes` (`operations:invoke` by default). Anonymous public
queries require none and may not declare any. Request admission checks only that the token is active
and bound to this resource; the admission then carries the token's scopes. `tools/list` shows an
authenticated caller only the tools its scopes cover. Calling a tool without a token answers 401 with
that tool's scopes in the challenge. Calling it with a token that lacks a scope answers 403 with
`WWW-Authenticate: Bearer error="insufficient_scope"`, whose `scope` lists the granted scopes plus the
missing ones, so a client can step up without losing access. Protected-resource metadata lists every
scope some tool requires. A scope is only an upper bound: operation authority still decides every
call.

An effect may opt into named standing scopes that match exact fields on its
validated input. The owning placement checks the standing policy for the
admitted principal and OAuth client, enforces its UTC daily cap and review date,
and writes the use record before dispatch. Approval evidence identifies either
the consumed review or the standing policy. A call with explicit approval state
still uses the exact-call review path.

An effectful tool call carries its retry key in the request's `_meta["archimancy/retry-key"]`. HTTP
clients may send the `Idempotency-Key` header instead; when both are present they must agree. The same
key returns the original result instead of running the operation twice. Tool schemas never gain a retry
field. The Server Card's `_meta["archimancy/retry-key"]` names both places. On listings and
results, `_meta["archimancy/operation-id"]` names the served operation's descriptor, never a retry key.

Token passthrough is forbidden. When an MCP operation calls another service, the workload obtains a
separate audience-bound credential through an explicitly declared provider capability.

The protected-resource endpoint, authorization-server metadata, client registration mode, extensions,
protocol revision, and operation-catalog revision appear in generated diagnostics.

## MCP catalog resolution

Standard `tools/call` carries a tool name and arguments, not the schema or catalog revision a client saw
during `tools/list`. Input validation therefore cannot prove that a still-schema-valid call reflects the
client's cached semantics.

There are no protocol sessions in either era. `tools/list` returns the active catalog revision in each
tool's `_meta["archimancy/catalog-revision"]`. On `tools/call`:

- with `_meta["archimancy/catalog-revision"]`, the tool resolves only if that revision is still served
  (active or draining) and gives the name the same operation and schema revision as the active catalog;
- without it, the call is accepted only when every served revision gives the name one meaning;
- otherwise the server answers `MCP_CATALOG_REDISCOVER_REQUIRED` and the client calls `tools/list` again.

Catalog resolution does not pin an authorization decision. Every call revalidates the current principal,
grant, target, audience and authority revision against the resolved operation.

Set `rateLimits` on an application MCP server to choose its anonymous, principal,
and client call budgets. The generated server uses the same limiter and call
audit as the default policy. Anonymous callers still use their network budget.

## MCP operation mapping

Each exposed tool records:

- stable MCP public name;
- stable Archimancy operation ID and version;
- the existing operation input/output schemas;
- declared errors;
- target and transport constraints;
- approval behavior;
- deprecation/replacement metadata.

Name collisions fail the build or require explicit aliases. Compatibility is enforced through
catalog-revision resolution (above). The server must not claim to detect a cached schema revision from
name-and-arguments validation alone.

The MCP server adapter owns protocol dispatch only. Operation execution remains in the runtime placement
already declared by the operation graph; MCP cannot move a transaction closure into an HTTP process or
move an external-effect task into a model transaction.

MCP progress and cancellation map to the operation where supported. Cancellation does not claim to undo
a committed command or external effect.

Resources, prompts, and MCP Apps are not inferred from operations. When enabled, they are separate typed
graph nodes with explicit identity, authorization, browser trust, content-security, size, and lifecycle
contracts. Tool completion cannot inject an unreviewed MCP App into a privileged administration surface.

## External MCP trust boundary

Consuming external tools requires:

- explicit server identity and canonical audience;
- tool allowlist or pinned typed discovery contract;
- credential source and rotation policy;
- request and response validation;
- egress declaration;
- timeout, retry, response-size, concurrency, and cost budgets;
- prompt-injection classification for retrieved content;
- audit of server, tool, arguments digest, result digest, and run causation;
- no secret interpolation into model-visible tool descriptions.

Discovered tools are data until admitted by policy. Discovery neither makes a tool available to every
agent nor grants authority to use it.

External tools are typed provider capabilities. Generated or pinned schemas may improve developer typing,
but invocation validates the negotiated live schema/revision. Incompatible discovery changes quarantine
the tool rather than silently accepting a broader contract.

Making an external tool available to an agent records both availability and the workload
credential/egress policy used to call it. It does not transfer the initiating user's token.

## Envoy MCP routing

When enabled, the MCP provider lowers routes through the qualified Envoy AI Gateway installation. It may
aggregate servers, filter or rename tools, validate JWTs, forward reviewed claims, enforce additional
rate/size policy, and expose protected-resource metadata.

Envoy policy is defense in depth. It does not replace Archimancy operation authorization, mint canonical
grants, or authorize external tool use because a route advertises the tool. The AI RFP owns the shared
gateway installation and AI routes; this RFP owns `MCPRoute` semantics and authorization. Both consume
one released TypeKro integration.

## Implementation increments

1. Pin the protocol/SDK revisions, enabled wire eras, extensions, and compatibility policy.
2. Define MCP server/client graph nodes, direct operation mapping and stateless catalog resolution.
3. Implement deterministic in-process and HTTP transport fixtures.
4. Implement protected-resource metadata, discovery, PKCE, resource indicators, and revocation.
5. Implement external client trust, allowlist, schema, egress, credential, and audit boundaries.
6. Integrate optional Envoy `MCPRoute` without transferring canonical authority.
7. Run per-era conformance, client interoperability, and adversarial acceptance matrices.

## Required gates

- MCP works through any conforming identity/OAuth provider and does not redefine its principal contract.
- The generated MCP schema is the existing operation schema.
- The generated MCP handler invokes the existing operation closure and contains no copied or
  independently configurable domain implementation.
- Relational, CRD/resource, query, search, and workflow operations expose through the same MCP mapping
  only when their transport/result capabilities are compatible.
- MCP exposure does not broaden another transport's grant.
- Wrong wire era, resource, audience, target, client, tool, operation version, or authorization revision
  fails safely.
- Token passthrough is detected and rejected.
- Public clients use PKCE and secure redirect constraints.
- Client credentials are enabled only through the selected reviewed extension/profile.
- Tool discovery collisions and incompatible schema changes fail safely.
- `tools/call` is resolved against an explicitly sent catalog revision or a name with one meaning across
  every served revision; ordinary name-and-arguments validation never claims to reveal the client's
  cached schema.
- External responses exceeding size/time limits are terminated and audited.
- Prompt-injection fixtures cannot broaden tool availability or authority.
- MCP client authorization completes through a real provider-backed browser flow and revocation
  terminates subsequent invocation.
- External MCP invocation uses a separately acquired audience-bound credential.
- Enabled MCP wire eras pass the selected SDK conformance and interoperability matrix.
- Optional Envoy routing does not change canonical operation authorization outcomes.

## Closed decisions

1. `2026-07-28` is the preferred wire era and `2025-11-25` is served for compatibility, both
   statelessly (November 2026, superseding the v0.7 pin to 2025-11-25).
2. The first Agentic Start exposes operation discovery, invocation, cancellation, denial, latency, and
   catalog evidence. MCP Apps UI extensions are deferred.
3. Exact compatible metadata refreshes may be adopted automatically. Tool additions, removals, schema
   changes, authority changes, and protocol-era changes require a reviewed catalog replacement.

## Definition of done

This RFP is complete when a protected MCP client can discover, authenticate, invoke, observe, and lose
access to an existing Archimancy operation through a pinned interoperable protocol; external MCP tools
remain bounded provider capabilities; inbound credentials never pass through to downstream servers;
catalog-revision resolution prevents stale schema assumptions from being reinterpreted; and optional
Envoy routing remains defense in depth rather than alternate authority.
Completion does not authorize v0.7.
