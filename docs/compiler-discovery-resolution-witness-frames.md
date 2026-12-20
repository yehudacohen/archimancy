# Compiler discovery resolution witness frames

Required discovery reproof records one exact resolution query with a finite
vector of participant outcomes. The query retains namespace, specifier,
importer, resolution directory, import kind, explicit closed recursion marker
values (including absence versus false), and import attributes. Each outcome
retains its original plugin ordinal/name and callback registration ordinal;
final native resolution is a separate participant. This changes storage
representation, not the resolver call chain, plugin order, callback return,
original error or native loader.

Previously each participating callback repeated the entire query as a separate
session entry. This can multiply entries for the same import. Frames intern the
query but preserve all previously recorded decisions and their identities. A
changed participant outcome latches `resolution-changed`; absent participants
and changed plugin/registration identities remain different in the complete
fresh-versus-baseline snapshot comparison. Completion order of independent
callbacks is not semantic order. The existing proof waits for all accepted
build work and original end fences before consuming snapshots.

The shared session limit stays 16,384 stored entries, including file, probe,
link, virtual and resolution-frame entries plus pending file reservations.
**Its resolution unit is now a complete query frame rather than an individual
plugin callback row.** This can admit more callback observations per stored
entry; it is an explicit bounded representation change, not evidence that the
application has fewer inputs. Each frame permits at most 16 participant cells
and 16 KiB of encoded outcomes; all frame query/outcome metadata is capped at
4 MiB. The original native resolver independently retains its own 16,384-query,
16-KiB-tuple and 4-MiB-metadata limits. Any unknown or exhausted observation
still makes the required proof fail. Numeric first-bound diagnostics include
these new frame limits and never include paths or error bodies.

Actual filesystem currentness, original bytes/digests, symlink and probe
observations, finite per-file limits and cumulative 256-MiB session read charges
are unchanged. No repeated read receives a byte-budget discount. This does not
pin an unchecked vendor tree, omit a plugin decision, evaluate emitted output,
raise a caller-selected cap, authorize private input traversal or confer
runtime eligibility. Ordinary cold discovery without a witness retains its
existing path. No new cache/runtime/public API is selected by these frames.

The motivating actual application refused one incoming aggregate witness entry
at the shared limit before Ready. Its issued diagnostic did not expose a
per-kind decomposition; it proves neither the cardinality of physical files nor
which category dominated. The representation is a plausible owning repair,
not a retrospective attribution or startup/performance result. Focused neutral
regression/type checks and a changed original application result must be
recorded separately. Focused qualification passed 124/124 tests across seven complete neutral files, 23 selected semantic roots with zero errors, and changed-file lint with zero errors/warnings. This is not whole-workspace CI, a production helper proof or a changed application result.

## Lossless metadata factoring

The next candidate addresses an observed 4-MiB aggregate metadata refusal,
not a corrupt counter. Each independent frame/native ledger interns repeated
quoted raw lexemes and participant strings in a session-local dictionary.
Alternating literal fragments and fixed four-hex-digit references reconstruct
all original query/outcome code units, including escaping, Unicode, whitespace
and explicit marker/attribute values. There is no path normalization, hash-only
replacement, omitted callback, cross-session dictionary or old proof reuse.
Canonical snapshots sort complete dictionary text, remap local references and
retain all cells, independent of callback completion order. Fresh snapshot and
byte-cache comparison/copy include the dictionary; unknown/missing/unused words,
invalid references and noncanonical encoding refuse.

Both ledgers retain separate 4-MiB ceilings, now charged as complete encoded
metadata: unique dictionary JSON strings, every reference and literal fragment,
row keys/values, commas and fixed structural headers. All additions are checked
before committing dictionary entries or a frame; refused growth changes neither.
This **changes the counting unit and effective admission** from expanded repeated
query/outcome JSON to losslessly factored metadata. It is not an identical old
raw-byte policy or a raised numeric ceiling. Each table also permits at most
65,536 dictionary entries and 16,384 query rows. The shared mixed-witness/pending
limit remains 16,384; the frame cap remains 16 participants and 16 KiB of logical
sorted participant/outcome JSON. Raw query/outcome bounds remain 16 KiB. Native
outcomes have an independent ledger with one native cell per query and their
original tuple/count checks. Repeats spend zero; changed observations latch and
retain the first value. Exhaustion remains fail closed.

These are encoded-evidence bounds, not a universal heap/CPU allowance. The native
and frame ledgers each retain their own counted copy. Map indices/reference
objects, temporary per-call staging, canonical snapshot copies and JS string
storage add bounded implementation overhead. A one-row expansion is bounded by
16 KiB of query plus 16 KiB of logical outcomes; fully expanding all 16,384 rows
could approach 512 MiB per ledger, and production does not materialize that
expanded graph. Validation expands/reconstructs only one row at a time; production
comparison keeps compact canonical snapshots. Dictionaries/references, indices,
cells and transient validation/snapshot work remain finite; no claim of constant
memory, zero-copy storage or a measured application fit follows.

Focused neutral economics compare the old raw format with the new actual codec
on 10/40/84 modules with 40 edges each and repeated long coordinates. These are
DATA fixtures, not a decomposition or reproduction of private application
inputs. Actual application Ready/warm response remains a separate required
result. The 256-MiB cumulative descriptor-read budget and all original filesystem,
currentness, complete-fresh-comparison, pending-work and join contracts remain.

Current lossless-candidate qualification: 140/140 tests across eight complete
neutral files, including 512 differential vectors, 10/40/84-module economics,
independent native/frame high-entropy ceilings, dictionary-before-copy and late
mutable-store controls. All 26 selected semantic roots passed (3,902 source
files loaded); lint reported zero errors, two warnings and 40 informational
diagnostics. Prior 137-pass/one rows-only assertion failure and the later
138-pass/test-fixture optional-property type failure remain retained. This is
selected Source qualification, not whole CI, actual application fit or Ready.
