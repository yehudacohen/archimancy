# Local retain-only transitions

Current `dev --target local` uses the API-owned Alchemy application lifecycle.
`--retain-only-transition` is refused with
`LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED` before compilation or admission;
it does not migrate a supervisor-era root. Preserve any root with a pending
transition for its separate migration operation. There is currently no CLI
resume/migration path for that root. Do not delete its state or volumes to
bypass the refusal. Status, reset custody checks and login are unchanged;
reset is not a substitute for the missing migration operation.

The protocol below describes the retained legacy supervisor implementation,
not a supported invocation of the current Local `dev` command. AWS-local still
uses its existing supervisor path and does not accept this flag either.

The local supervisor requires an explicit retain-only transition when a structural
rebuild removes a resource whose runtime reports retained volumes. This transition
is limited to the same application, target, profile, project, and active supervisor
lease. It records detached volumes so later reset and cleanup operations cannot
silently acquire deletion authority over them.

The legacy protocol prepared a versioned transition manifest against an
already-ready supervisor state. The manifest binds the active lease, exact source and target plan digests,
the complete removed resource set, and every preserved resource with retained
volumes. Each resource entry includes its current runtime ID and exact retained
volume IDs:

```json
{
  "apiVersion": "archimancy.localRetainOnlyTransitionRequest/v1alpha1",
  "transitionId": "canonical-provider-aliases-v1",
  "application": "example",
  "target": "local",
  "profile": "starter",
  "projectDigest": "sha256:...",
  "leaseId": "...",
  "sourcePlanDigest": "sha256:...",
  "targetPlanDigest": "sha256:...",
  "removedResources": [
    {
      "resourceId": "database.legacy",
      "runtimeId": "...",
      "kind": "container",
      "volumes": [{ "id": "...", "retained": true }]
    }
  ],
  "preservedResources": []
}
```

The supervisor validates the full manifest before changing credentials, bindings,
or runtimes. Missing, extra, stale, or identity-changing entries fail closed. It
then persists transition intent before stopping resources, removes obsolete
runtimes with retained-volume deletion disabled, and writes detached inventory
with the source plan and last lifecycle owner. The manifest is consumed by the
first successful structural reconciliation; stable reloads do not consume it.

An interrupted transition is resumed from its durable record on the next startup
with the exact target plan. A removal with an unknown acknowledgement is repeated
with deletion disabled. A removal already recorded complete is not repeated. If
target startup fails, obsolete writers remain stopped and the detached volumes
remain recoverable; the supervisor does not compensate by restoring a duplicate
writer or deleting data. Each recovery lease is added to the transition before
cleanup resumes, and the explicit target-ready phase permits recovery on either
side of the final active-state write.

Ordinary reset still removes active application-owned retained volumes. Detached
inventory survives reset and later local restarts. Reset refuses a noncommitted
transition before calling lifecycle or runtime cleanup, including when detach
inventory has not yet been written. An in-session reset first excludes new reloads
and reconciliations, waits for already admitted work, and then rechecks the durable
transition. Unknown, null, or malformed transition and inventory
schemas also fail closed. Deleting, merging, copying, or
transferring ownership of a detached volume requires a separate disposal or data
migration contract; retain-only transition authority permits none of those actions.
