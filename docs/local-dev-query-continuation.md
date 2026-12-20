# Private same-query continuation

This private path qualifies a same-query update from an explicit query
candidate. The Local watcher uses the serving artifact inventory for ordinary
query, handler and module edits. See [Local development iteration sprint](local-development-iteration-sprint.md).

A persistent compiler keeps its original cold selection, evaluated graph and
source/lease checks. Each committed native generation gets a separate facade.
The facade checks the exact current Ready compiler before and after accepted
work. A candidate records the exact facade compiler that issued it; old handles,
old candidates, copied objects and foreign roots cannot prepare a new generation.
Only the same query can continue. Another query requires cumulative body/output
composition and a current native baseline; replaying cold siblings would undo
an earlier change and is refused.

The actual native Ready callback runs after apply/readiness and the durable
current Ready CAS. It withholds the previous root while retirement joins and
makes the new root eligible only on success. A failed CAS never invokes this
transition. Cleanup failure after durable Ready must not restore stale
eligibility; close retains uncertain custody.

A successor Ready closes the preceding prepared byte reference after joined
application users. An ordinary cold Ready first joins accepted query uses,
including late initializers/preparations, then retires old compiler writers,
closes prepared references and joins publication owners. A callback cannot join
itself through the query-use set. Failed or uncertain joins latch close-incomplete
and withhold storage release. Existing host budgets/caps remain; this is logical
accounting and cooperative currentness, not an OS write lock or general custody
proof. Failed/uncertain roots can retain references until owner close.

Close denies new facades first, then joins the existing cache, writer and byte
owners. It adds no PID control, provider selection, credential source, principal
or new deletion route. Existing currentness, private-input, resolver and complete
byte checks remain mandatory.

The next selected gate must demonstrate two changed responses on one controller,
unchanged sibling PID and birth after each, old-handle refusal, ordinary cold
checkpoint, and joined close. Inert tests do not establish these outcomes.
