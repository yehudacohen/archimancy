# Declared query database capture

An inline query or view callback can refer to the exact database explicitly selected by its declaration, including a database returned by an included application profile. Compiler instrumentation records the callsite identifier during discovery. Serialization compares the live value with the owning query database by object identity; equal names do not establish eligibility.

The original callback source and location remain intact for warm body provenance. Dependency analysis substitutes a fresh compiler alias only inside that callback; ordinary helper imports retain their separate lexical scope. Runtime emission resolves that alias through the existing managed application database handle. Schema, credentials, provider configuration and live handles are never serialized into this metadata.

Absent or inconsistent selected bindings and alias collisions refuse compilation. Named, imported and reused callbacks keep ordinary dependency resolution. Database selection, provider/profile authority, managed execution, currentness, admission, closure bounds and request deadlines are unchanged. This is an internal lowering correction, not a database permission grant.

A compiler regression is not proof of application recovery or performance. Verify the changed response and unchanged sibling through the real application lifetime before declaring the consuming journey repaired.
