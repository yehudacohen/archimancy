# Helper-local callback dependency aliases

The callback expansion boundary retains the lexical owner of every nested
helper leaf. Two ordinary calls may have the same spelling in different helper
functions without referring to the same JavaScript value. When those values
differ, graph-only keys retain both observations. The authored callback/helper
source and each captured function remain unchanged; no validator is renamed,
copied, evaluated, or substituted by this bookkeeping.

This is a conservative opaque-call case, not proof of purity. Only unadorned
nonconstructable ordinary/async callables with intrinsic function prototypes
qualify. Decorated/custom-prototype or symbol-bearing values, explicit root
bindings, multiple values within one owner, object-operation observations and
aliases under maintained runtime factories retain the original conflict.
Equal-value and noncolliding aliases retain their existing names. Every original
call value and awaited flag is retained; graph keys cannot overwrite an
original identifier. Source names that are Object.prototype members are own
data properties rather than prototype lookups.

Model/query binding can be nominal-only with no visible callable marker.
Those existing binders therefore add a one-way negative alias guard. It has no
operation lookup, admission, unmarking or execution capability. The owning
registries still determine model/query identity, scope and authority; the guard
only prevents treating their values as opaque calls. Provider dependency
registration is checked through its existing registry. Currentness, source
resolution, runtime injection and invocation authorization are unchanged.

The neutral controls include real ArkType validators in ordinary HTTP
registration, retained own helper results, await/call/provenance conservation,
same-owner/root conflict, runtime-factory/object-operation/decorated/nominal
capability conflicts, cycles, stable graph-only keys and prototype-member
source names. They exercise in-process authoring, not a live HTTP server,
installed artifact, compiler child, provider, SQL/RLS, consumer adoption or
save-to-response measurement. Source tests are unrun until their recorded
ordinary qualification boundary; no historical result qualifies this change.
