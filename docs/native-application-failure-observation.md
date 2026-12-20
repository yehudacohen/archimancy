# Closed application failure observations

The Source accessor is applicationFailureObservation(caught) from
@archimancy/deployment-alchemy (also the existing operation-failure subpath).
It reads only the exact already-issued weak identity. It never inspects Error
properties, follows causes, invokes accessors or converts arbitrary values.

The immutable historical snapshot contains the existing finite native class and optional
fixed code, operation phase, recovery check and existing startup phase. For a failed
recovery step it also carries `recovery`: the compiler node id the step checked
(`kind:family:name` grammar only), the last readiness probe's closed numeric outcome,
and the failed readiness answer's closed classification (booleans, counts, dependency
families and the node ids of pending remote dependencies). It omits messages, stack,
paths, URLs, dependency names, response text, SQL, configuration and credentials.
Absence is undefined: it neither classifies the error nor establishes success.

Recovery readiness confirmation (after apply, update, host restart, rollback and each
passive monitor sample) repeats the readiness probe, at most five probes, until the
host policy's `recoveryReadinessTimeoutMs` (default 10000 ms). A generated host's own
readiness answer can fan out to its remote dependencies before it replies, so a single
one-second sample is not a failure on a loaded host.

Registration and owned reaggregation capture the snapshot where they already
construct source-owned summaries. The existing thrown identity, failure ordering,
provider effects, teardown, currentness and resource limits are unchanged.
The observed primary label is the existing source grouping, not proof of earliest
wall-clock cause, a unique module, causal attribution or an application authority.

Copies, proxies, lookalikes and decoded serialized records cannot issue a snapshot.
A caller may retain the explicitly encoded closed snapshot as historical DATA;
that DATA does not grant authority or nominal error provenance. A later package
or weak registry cannot re-observe an old serialized private exception.
This API is observation only and grants no retry or private-record access.

Source integration status: ordinary regression, types/lint and consequential
review must qualify this change. Exact normal artifact publication/adoption and
the original failed journey remain separate obligations. This documentation is
not evidence that the accessor exists in an older installed package.
