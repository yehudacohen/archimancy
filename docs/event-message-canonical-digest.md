# Application message semantic digests

`canonicalApplicationMessageDigest` uses Core Canonical JSON v1 with the named
`application-message-semantic-digest` policy. Object keys use UTF-16 code-unit
order, independently of the host locale; integer-looking keys follow the same
order in serialized bytes. JSON-compatible object `undefined` is omitted and
undefined or sparse array entries become `null`. Root undefined, non-finite
numbers, cycles and unsupported objects are refused. Errors at this public
boundary retain their existing value-free message categories.

Core preserves an own `__proto__` JSON property as data without invoking a
prototype setter. Sparse indices obey their named policy, and custom array
iterators cannot replace indexed JSON values. Strict-policy sparse input is
refused at its missing index. These corrections repair formerly lossy or
non-JSON output; they do not introduce another serializer or implicit adapter.

## Compatibility and lifetime

The inspected outbox source computes digests after reading an exact committed
command/outbox/result join. The local broker source computes its envelope digest
from the stored message body. Their owning live session compares fresh
observations; the inspected writers do not persist these digest strings in the
outbox tables. The process-owned observation membership, lease, generation,
authorization and provider checks remain mandatory. A digest or serialized
observation cannot supply those rights.

Ordinary ASCII vectors retain their exact digest. Non-ASCII/mixed-case ordering
and integer-looking keys can change from the former locale/JSON.stringify
algorithm. The shared codec also changes formerly lost prototype-named data or
invalid sparse output. Historical observations, artifacts, signatures and unit
identities stay bound to their original bytes and implementation; never rewrite
or silently accept an old digest under a new identity. The affected messages
must be freshly observed through their owning source and the same qualified
cohort. No legacy-digest fallback or permission to rebaseline retained state is
added. Durable consumers of Core's affected edge values still need explicit
retained-byte and migration evidence before release.

This is an unreleased source correction. The neutral fixed-vector, locale,
JSONB/broker, prototype-key, sparse-input and signed-envelope round-trip/tamper
regressions are pending execution. The signed-envelope check retains the existing
ASCII token vector and verifies that changing prototype-named payload data is
covered by its signature; no cryptographic primitive or key policy is changed.
It does not qualify a new package cohort, original provider lifetime, consumer,
M2 performance result or deployment.
