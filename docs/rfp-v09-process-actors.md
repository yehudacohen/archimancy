# RFP: Isolated Process Actors

**Status:** Proposed preview provider facet under the 2026-09-20 manifesto amendment; no external substrate, public API or v0.9 release promise is yet accepted.

## Purpose

Some application capabilities are naturally long-lived processes with a working filesystem: browsers, agent harnesses, code workspaces, source connectors and MCP/tool servers. For these, serializing selected fields into an ordinary durable object and rebuilding the process after every idle period can duplicate process, pool, checkpoint and routing machinery. Archimancy should offer a typed process-actor execution capability whose first distributed provider is evaluated against Agent Substrate as a real implementation path, not a disposable demonstration.

## Semantic and physical state

The application declares a stable logical actor key, version, process image/template, permitted ingress/egress, scoped credentials, resource limits, idle/retention policy, snapshot compatibility, and capability-specific operations. Archimancy owns application identity, admission, durable work/effect receipts, cancellation, version migration, explanation and artifact evidence. The physical provider owns isolated OCI execution, warm capacity, routing, checkpoint/restore, placement, process filesystem and operational health. A memory/filesystem snapshot is useful process continuation, but is neither the canonical application transaction log nor an authorization receipt for an external effect.

The application graph composes an existing logical `application.actor(...)` identity with a capability such as `browserActor()`, `AgentHarness` or `CodeWorkspace`. It does **not** create a second durable process-actor identity or turn log. `ActorRuntime` remains the semantic admission/turn/receipt owner; a distinct typed `ProcessActorRuntime` implementation binding is the *physical execution facet* for processful capabilities, selected by the profile and concrete provider binding. Its handle carries the logical actor key and fenced epoch, image/template and operation identity. A process provider cannot admit a turn, grant access or interpret a snapshot as an effect receipt. A profile may bind ordinary actors to Celld and this facet to Agent Substrate independently; each physical plan must show both selections, Secret/configuration provenance and retained-state migration under the provider-bindings RFP. This typed facet does not force every actor into a container. If the source graph cannot express this composition without another authority, reopen this contract before implementation rather than adding a parallel runtime.

**Current source:** `@archimancy/runtime/process-actor-runtime` defines the
`ProcessActorRuntime` provider contract: `ensure` binds one process to an
actor id, key, epoch and fence; `endpoint` returns a sealed endpoint whose
per-epoch credential never serializes; `exec` runs bounded commands without
the process's secrets; `suspend`, `release` and `observe` cover resume under a
new epoch, crash detection and cleanup with exactly one owner. A newer epoch
fences every older handle. `@archimancy/runtime/process-actor-runtime-conformance`
is the provider conformance suite. `ProcessActorRuntime.local`
(`process-actor-runtime-local`) runs plain local processes: **not isolated,
development only**, no egress enforcement and environment secret injection
only. It refuses an egress allow list rather than pretending to enforce it.
The maintained OpenCode `AgentHarness` runs `opencode serve` on this host.
There is no separate `BrowserPool` facet: a browser pool is a named
`ProcessActorRuntime` binding with a browser engine template, so one host owns
capacity and cleanup. The graph token for profile selection arrives with the
browser slice, its first second consumer. Verify a browser turn's authority
and receipt still come from the logical actor while its standard-protocol
traffic uses the scoped physical lease.

## Consumer journey and browser mapping

Implement a real browser-backed retriever only for a source that actually requires rendering. The internal worker-to-browser WebDriver lease is service authenticated and fenced; public observation does **not** carry a source-site or customer principal session. Principal-authenticated retrieval requires separate principal, secret and revocation qualification. Consumers may use direct HTTP/API retrieval where sufficient and must not wait artificially for browser capacity. Named consumer milestones and cross-service campaign acceptance remain with the consuming application and its integration program. A browser pool is a named `ProcessActorRuntime` binding over the selected provider's `WorkerPool`/`ActorTemplate`; it cannot create a second physical pool, actor identity or queue. Run a pinned browser image using standard BiDi/WebDriver protocols; keep the WebdriverIO client types and protocol lease/gateway requirements of `rfp-v09-durable-browser-actors.md`. Browser state may resume from a versioned process snapshot if the provider proves this exact image/runtime/network combination. On loss, incompatible version or live-handle invalidation, issue a new epoch and restore only safe profile state. Never infer that a frozen browser resumed a website transaction successfully. Archimancy owns generic lease fencing, the actor-owned protocol gateway runtime and process cleanup. Its selected concrete process binding supplies a separately auditable **network egress enforcement gateway runtime** on every browser connection path; no raw process route bypasses it. On Agent Substrate that runtime is Substrate's own policy enforcement point, which also injects credentials at egress, rather than a gateway Archimancy builds. The source-owning consumer owns per-source destination/principal policy decisions, supplies them to that gateway, and independently audits enforced redirects, subresources, WebSockets and cleanup. An absent/stale decision or unreachable gateway fails closed; neither a pool NetworkPolicy nor a consumer's policy document by itself enforces egress.

Then use the same process-capacity facet for an agent harness/workspace or tool-server process, preserving the separate `AgentHarness`, `CodeWorkspace` and tool authorities. Its application identity/receipts still come from the logical actor composition; it is not implicitly hosted by Celld. AX may provision such tasks/workspaces atop Agent Substrate, but AX task trees and model configuration do not become Archimancy workflow, grant or product authority.

## Acceptance and failure campaign

## Pinned substrate and AX eligibility boundary

The evaluated Agent Substrate control plane is pinned at the `v1.0.0` tag,
commit `b34fbee742906494b5eb4f1f36987176bf8770a4` (2026-11-05). Moving from a
pre-1.0 install to 1.0 requires a reinstall, per the upstream upgrade guide.
AX is pinned at
`d8ed0fe38bceb7842d3c47817d53d16ccdfcb601` / tree
`046837aeba884ea6fdc1001eb27e0cd7834f0d6d`. Substrate installation and
immutable control-plane registration are distinct from Archimancy actor/provider
authority. There is one logical actor, one selected physical pool, and one
admission/receipt/finalization frontier. Substrate may own hot
actor/worker/snapshot mechanics only. Neither a Substrate snapshot nor AX Redis
state is an Archimancy business receipt or external-effect proof.

Pinned AX is **not** an eligible direct browser host, process, or external-effect provider.
Its Task/Actor scheduler, wildcard `*:443` gateway default, continuation after
egress-policy apply failure, and cluster-wide Secret get/list/watch access are
fail-closed counterexamples. Before any AX path is eligible, it must remove or
fence duplicate Task/Actor lifecycle behind the selected Archimancy binding;
reject missing gateway or policy failure before actor resume; prohibit wildcard,
router/control-plane/raw-client bypass; project only exact scoped Secrets; and
add negative tests. AX Model/key values never enter application graphs, plans,
logs or browser bundles; there is no paid/model fallback.

The selected Archimancy binding operates the protocol gateway and separately
auditable egress-enforcement runtime. The source-owning consumer supplies immutable destination
policy epochs and audit. A missing/stale decision, gateway loss, direct route,
redirect, DNS/rebinding/address-family change, subresource/iframe/worker/service
worker/WebSocket/download path, lost acknowledgement, version skew, retained
state, or unknown remote effect fails closed. Restored state requires observation
and reconciliation, not replay-as-success.

Build from reviewed source and consume the exact process-provider artifact in the original consumer journey; its integration program owns named multi-service cases and results. Exercise actor creation, concurrent targeting, idle suspension, resumption on a different worker, process crash, worker loss, restart, version change, snapshot restore, bounded cleanup and retained-state migration. For browser work, include WebDriver lease fencing, credential rotation, cookies/storage, network redirects/subresources/WebSockets, evidence and downloads, duplicate or lost acknowledgement, and an external mutation whose outcome is unknown. Prove tenant/principal isolation and per-destination egress with a separately enforced gateway; pool-level Kubernetes NetworkPolicy is insufficient for a consumer's source policy. Measure snapshot size, storage churn, activation latency, warm capacity and teardown against the Celld-specific design.

Agent Substrate 1.0 checks every control-plane call against OpenFGA roles scoped per atespace. The Archimancy binding talks to `ate-api-server` with a principal scoped to its atespace; the bootstrap owner must not be the shared `ate-client` ServiceAccount outside development. Its raw API and snapshots are still never exposed to application principals. Process memory and snapshots can retain credentials; encryption, retention, rotation, access and deletion must be qualified. Pin the exact source/artifact and keep the provider replaceable behind the conformance suite. An isolated process that launches once is not acceptance.

## Consequence for existing proposals

`rfp-v09-durable-browser-actors.md` keeps its browser API, standard protocols, authority and evidence contracts. The preferred engine is Moli, with Chromium as the fallback for capability or startup incompatibility. Both qualify through one browser conformance suite on a `ProcessActorRuntime` host. Its Celld-native Moli phases are superseded. `rfp-v09-specialized-agents.md` keeps logical agent and workspace authority but must permit a process-actor provider to host the harness and workspace without forcing the default Celld-worker-to-separate-process topology. Do not deepen either physical path before a source-owned end-to-end implementation compares the alternatives.

## References

- [Agent Substrate architecture](https://github.com/agent-substrate/substrate/blob/main/docs/concepts/architecture.md)
- [Agent Substrate authorization](https://github.com/agent-substrate/substrate/blob/main/docs/guides/authorization.md)
- [Agent Substrate upgrade](https://github.com/agent-substrate/substrate/blob/main/docs/guides/upgrade.md)
- [AX concepts](https://github.com/google/ax/blob/main/docs/concepts.md)
