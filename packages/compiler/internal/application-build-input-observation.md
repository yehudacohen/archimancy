# Owned parser-byte observation DATA

The existing guarded byte-owning input loader now records a shared canonical
v2 label containing the exact canonical Source path, selected supported parser
loader and actual returned byte count. The existing witness stores only the
SHA of those parser bytes. No extra path reread, body serialization or metadata
checksum substitutes for the guarded original descriptor stream/close.

The per-target adapter recognizes only this exact bounded v2 shape. Metadata
bytes must agree; duplicate parser frames or disagreeing file/parser evidence
refuse. Unknown virtual values are not interpreted as paths; virtual-only legacy
v1 frames have no authenticated byte count and stay unavailable. Loader changes
change the fingerprint. Both paths join the existing baseline codec with
closed:false; no new argument promotes them into reuse or complete closure.

The label is DATA, not nominal producer issuance. The actual current owner must
authenticate the producer/scope, join the real SDK callbacks/build and replay
all virtual/resolver/configuration/plugin/unit/output proof before any separate
complete witness can admit reuse. Neutral-file/inert-callback tests do not run
the actual Native parser/build. The loader/frame implementation now lives in maintained bundling Source; old
private paths delegate to that same body. The production workflow prepared-build
operation selects it only inside an existing witness scope and returns actual
joined snapshot DATA. The private adapter/concrete driver/CLI integration remains
unselected, with original bounds/privacy/source-class,
private configuration, output verification, lifecycle and authority unchanged.
