# Starter billing read states

The maintained product billing/usage and research billing views use the existing
public query snapshot state. Details, totals, empty states and management
controls are shown only when data is defined, phase is `ready`, the snapshot is
not stale and no query error is present.

An unknown first read shows loading. A failed read shows a bounded unavailable
state. A cached snapshot undergoing loading, reconnecting, stale or failed
refresh is hidden until the SDK reports a readable result again. This is a
presentation rule over the public SDK state, not a new cache or an independent
freshness, membership or authorization guarantee.

Retry and the explicit ready-view refresh call only the existing dashboard
`refresh()` and contain a rejected read without rendering its private error.
A failed read cannot establish whether an earlier billing mutation had an
effect. The view makes no no-effect assertion. Existing mutation inputs,
server authority and in-flight mutation continuations are unchanged.

All React state hooks remain unconditional before these early read-state
returns. The regression fixture type-erases and executes the complete actual
maintained template component/helper bodies under real React SSR with inert
query-state, UI and command seams. It does not run a query transport, browser,
provider, generated consumer or payment operation. Generated-project semantic
types, browser/hydration continuity and consumer adoption remain separate
qualification; newly authored controls must not be reported as passed until run.
