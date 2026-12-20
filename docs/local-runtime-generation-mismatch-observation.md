# Retained generation mismatch observation

The original joined cold compiler writer supplies a complete generation
inventory. Every retained pin continues to rehash that whole tree, including
assets, empty directories and modes. A changed inventory still refuses with
`LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED`; no observation can recapture it,
ignore new files, adopt a path or authorize execution.

For a successful re-observation whose digest or logical byte count differs,
the existing `generationRetention.lastInventoryCurrentnessRefusal` now carries
an optional `changes` projection. It contains added, removed and changed file
counts; the corresponding directory counts; total-byte direction (`same`,
`increase`, `decrease`); and a fixed `familyMask`. A changed file counts once
even when its mode, size and digest all change. Directory changes describe
membership or mode, not directory timestamps. A rename appears as removal and
addition. The projection does not distinguish which actor made the change.

The mask uses these fixed compiler-root bits:

| Bit | Root |
| --- | --- |
| 0 | agents |
| 1 | http |
| 2 | jobs |
| 3 | lakehouse-publishers |
| 4 | managed-models |
| 5 | mcp |
| 6 | processors |
| 7 | reactive |
| 8 | workflows |
| 9 | host |
| 10 | typekro |
| 11 | private-configuration |
| 12 | every other member/root |

These labels are compiler layout categories, not executable membership or
trust classes. Arbitrary member names, paths, digests, contents and Error
properties are never included. Both the parent capture and durable writer
strictly validate the finite projection. Older comparison observations without
`changes` remain supported. Child IPC still cannot issue parent retention data.

This comparison reuses the two inventories already held by the original
guard. It performs no extra filesystem observation, runtime probe, directory
walk, body read or application execution. It provides no historical file or
writer attribution when an earlier failure retained only comparison booleans.

A completed compiler writer proves writer join and directory origin; it does
not make the owner-writable filesystem immutable while application processes
run. Some native process working directories are inside that inventory.
Runtime-relative writes there are a concrete possible mutation path. The
query compiler first checks the cold baseline and only then allocates a fresh
warm output directory, so a refusal before that allocation cannot by itself
identify a warm compiler writer. A demonstrated legitimate state writer must
use its owning supported mutable storage outside the immutable compiler bytes;
the guard must not be weakened or the mutated tree adopted as a new baseline.
