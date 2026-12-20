# Write amplification

`scripts/benchmark-write-amplification.ts` on a throwaway local PostgreSQL 17
cluster. One operation is one admitted edit of a document that creates child
rows through nested model operations in the same transaction. WAL is the
`pg_current_wal_lsn()` delta per operation, with a checkpoint every 10
operations (more full-page images than a 30-minute checkpoint cycle).

| File | Change | Writes per op | WAL bytes per op | Full-page images per op |
|---|---|---|---|---|
| `0-baseline.json` | before | 25 | 622,700 | 46.6 |
| `1-retention.json` | partitions, purge by drop | 25 | 588,594 | 42.8 |
| `2-store-once.json` | each event and change stored once | 25 | 394,506 | 29.7 |
| `3-batch.json` | nested writes share one inbox row and result | 25 | 267,810 | 20.3 |
| `0-baseline-65-writes.json` | before | 65 | 1,593,119 | 109.5 |
| `3-batch-65-writes.json` | after step 3 | 65 | 659,494 | 42.2 |
| `0-baseline-65-writes-zstd.json` | before, `wal_compression=zstd` | 65 | 1,321,949 | 126.6 |
| `3-batch-65-writes-zstd.json` | after, `wal_compression=zstd` | 65 | 542,750 | 42.2 |
| `3-batch-65-writes-plain-children.json` | after, child rows without history or events | 65 | 160,246 | 5.9 |

Every child write in the default workload declares history and a lifecycle
event. `--child-records plain` drops both from the child rows; the parent keeps
them.
