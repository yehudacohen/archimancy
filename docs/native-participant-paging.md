# Transaction-bound participant paging

Promoted models expose `findPage({ where?, limit, cursor? })` inside an active
`Model.edit` transaction. The managed closure must declare/infer the participant,
just as for `get` and `find`. Each page accepts an integer limit from 1 through
100, selects at most one additional raw row, orders by the model identity and
locks selected rows through the existing transaction with `FOR UPDATE`.
`find` retains its existing 1-through-101 raw-row limit and no cursor support.

Outside a `Model.edit`, every function-native callback (an HTTP route, a feed
page, a stream processor, a workflow task, an agent tool) pages too, through the
readers the framework installs for that one invocation. They select without row
locks, under the admitted context: a feed page reads in its own transaction (and
sees its earlier writes), other callbacks read each page in a short read
transaction, as `get` and `find` do there. Their continuation belongs to the
invocation, model and filter, and refuses once the callback has settled. In the
same callbacks `Model.insert` outside an edit is one durable create command of the
trigger (nested in a feed page's transaction), and an edit or insert may target
any model the compiler inferred as written, not only the first.

Only a feed page, and a stream processor that calls model operations without
an inferred write transaction, run the whole callback in one transaction whose
readers page inside it. In the other callbacks each `Model.edit` (and each `Model.insert` outside one) is its own
durable, idempotent command that commits when it returns: a later page sees it,
but a later failure in the callback does not undo it, and a retried delivery
replays the retained result. To write and page as one unit, page inside the
`Model.edit`: the edit's participants page in its transaction, see its own
inserts and updates, and roll back with it (matrix case `/touch-in-edit`).

The result is `{ items, nextCursor? }`; items are ordinary model snapshots.
Continue until nextCursor is absent, including after an empty visible page.
Managed rows awaiting deletion are hidden by the same authoritative visibility
check as point reads. Continuation advances through raw identity order, so hidden
rows cannot falsely finish the scan. JSONB filters must also be JSON-encodable; bigint filters refuse before SQL.
Native numeric identities retain numeric
ordering, and equality filters remain parameterized. Filter identity preserves
scalar types (including native Date and bigint), rejects non-finite numbers and
unsupported values, and never equates a numeric value with null or a string.

A continuation is an opaque, frozen in-process token. It belongs to the exact
active participant invocation, transaction, model and equality filter. Do not
serialize, copy, store, or reuse it in another edit. A changed filter, copied or
foreign token, expired participant, staged-parent query, or read outside an
active command transaction refuses before selection SQL. Page size may change
between pages. No remote query, application database handle, independent
connection, or stronger transaction isolation is granted by this API.

Every selected row, including the extra lookahead row and hidden deleting rows,
stays locked until transaction commit or rollback. FOR UPDATE conflicts with
updates, deletes and foreign-key inserts requiring a key-share lock on those
rows. PostgreSQL does not escalate these row locks into a table-wide lock as the
count grows. Unselected rows and new inserts remain outside this protection.

Applications own their total row quota and overflow decision. A command can
accumulate visible rows until its authored quota plus a sentinel, reject the
command on overflow, and retain the existing atomic rollback of model,
participant, history and outbox writes. A cleanup command may page and delete
within the same transaction. The framework neither truncates the application
quota nor substitutes its page-size policy for a total-row quota.

Paging preserves the current transaction and row locks. Under the existing
READ COMMITTED isolation it does not independently promise a point-in-time
snapshot over multiple pages, or lock rows that have not been selected. A domain
lock can establish the application's consistency only when every competing
rowset writer follows that lock contract. Arbitrary concurrent rowset snapshots
need a separately qualified isolation/locking contract. Long scans also retain
locks longer; application task deadlines remain authoritative.

## Deterministic contract failures

Invalid participant query/page contracts produce a source-issued execution
contract error with a finite code and retryable=false. Generated Hatchet tasks
translate only genuine framework errors to the SDK's NonRetryableError; ordinary
exceptions and transient provider failures keep existing retry behavior.
Transport carries the version, closed code and retryability, never local model,
filter, cursor, message or stack values. A caught child refusal does not fail a running parent result wait. The known
SDK child-result boundary decodes only the exact reserved carrier. If it escapes
the authored parent, the root worker converts that nominal failure to a
NonRetryableError too; otherwise the parent can recover and return success.
Result observation requires authoritative terminal parent failure before
projecting a recorded task refusal. Provider terminal-propagation latency remains
a live qualification boundary.
The provider-side carrier is an exact reserved representation, not a
cryptographic attestation of the original exception constructor; authored code
with that exact reserved carrier can imitate it. This observation grants no
execution, cancellation, retry, resource or authority action.
Generated HTTP workflow waits return HTTP500 with that closed code rather than
waiting for the result deadline. Declared application failures retain their
separate authored error contracts.

Qualification is recorded with the frozen owner release. Neutral transactional
and emitted-runtime regressions do not establish an original application's
quota, cooperating writer lock contract, or live provider result timing.
