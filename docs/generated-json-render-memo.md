# Generated JSON representation memo

The compiler retains a bounded memo of the emitted gzip9/sha256 expression for
exact serialized UTF8 document bytes. Serialization and raw-buffer creation
still occur on every invocation: object identity, mutations, getters/toJSON,
key order and failures retain their existing semantics. Only the immutable
expression is reused. Each emitted runtime still inflates its complete payload
under the original length bound, verifies the same digest, and calls a fresh
JSON.parse. No source/callback proof, catalog validation or authority is cached.

The compiler-process host policy is 64 entries and 8MiB of retained logical UTF8
keys plus expressions, with least-recently-used eviction. This is not a total
heap measurement; retained UTF16 strings may cost roughly twice their UTF8 byte count, and Map/object overhead and transient buffers remain separate. No total heap ceiling is claimed. An
oversized, failed or disabled-cache entry remains uncached. Private renderer
construction captures finite integer limits; application/HTTP/plan/env settings
do not choose the default policy. The memo may span compilations in a long-lived
compiler process, but content equality is byte-based and bounded.

The same full catalog reaches multiple workload emitters, so avoiding repeated
gzip/hash is a concrete source-level reduction. The neutral tests prove call
count, exact expression equality, fresh hydration, mutation/order misses,
toJSON behavior, failure retry, entry eviction and oversized fallback. They do
not establish savings on the original application or explain its 30-minute
compile. Esbuild builds and source reproof remain separate repeated work.

A source-mutation control requiring an explicit clean owned checkout is
`scripts/check-generated-json-memo-controls.mjs --run` with maintained
BUN_EXECUTABLE. It disables the hit and requires the same-document call-count
assertion to fail, then restores exact source. It does not build or run services.

The five dynamic imports in generated-json-render-memo.vertical.test.ts are labelled static-import exceptions because resetModules gives each mock/call-count case a fresh compiler-process memo. They do not load application-controlled modules.
