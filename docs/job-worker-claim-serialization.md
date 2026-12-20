# Durable job worker claim serialization

The durable job worker serializes its asynchronous store-claim loop for the full
claim operation. Repeated admissions, registrations and polling wakeups cannot
start competing drains while a claim is awaiting storage. A wakeup arriving during
a drain is retained and reconsidered after that drain finishes.

Previously the scheduled flag was cleared before the asynchronous claim completed.
A deterministic regression reproduced four simultaneous claims with concurrency set
to one. Real PostgreSQL conformance also exposed a queued cancellation completing
successfully while another job should have occupied the sole execution slot.

The focused regression holds the store claim pending while admitting two jobs,
asserts only one claim is pending, then releases it and verifies both results.
The durable runtime, controller and remote suites pass 23 tests with this repair.
The actual PostgreSQL campaign passes 11 tests, including the cancellation contract;
that campaign also contains uncommitted intent-migration tests and is not an isolated
packed-artifact qualification of this patch. Installed worker and maintained-line
integration remain open.
