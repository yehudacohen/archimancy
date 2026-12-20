# Native Local private credential projection

A native API host can bind an existing private file to an authored provider
credential's exact `v1 Secret` namespace, name and key. Use
`captureApiLocalNativeProtectedCredentialSource({ reference, path })` from
`@archimancy/server/local-native-operation-api`. Pass the captured source in the
controller's `protectedCredentialSources` option or call
`controller.bindProtectedCredentialSources([source])` after admission and before
start. Admission validates the declaration and reports whether its source is
bound or pending. A host can compile while another service prepares the file.
An application-owned `secret.env(NAME)` declaration can use the corresponding
entry of a captured `protectedCredentialFile`.

Capture checks filesystem metadata. The file must be regular, singly linked,
and owned by the current user. It must be mode 0600 in a canonical owner-only
0700 directory and at most 64 KiB. Clones, duplicate references and conflicting
paths refuse. Local checks the binding before application apply. A missing
binding reports `LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING`. An extra binding
reports `LOCAL_PRIVATE_CREDENTIAL_SOURCE_UNDECLARED`. Replacing a captured file
or changing its custody reports `LOCAL_PRIVATE_CREDENTIAL_SOURCE_CHANGED`.
Correct the binding and retry start with the same controller.

The compiler binds each credential declaration to its selected implementation,
runtime, graph and workload. Emitted bytes and compile identity carry the
Secret reference. Before spawn the Root rechecks the original file under its
current lease and registers values for log redaction. It sends only the selected
source metadata to each child through a framework-owned runtime slot. The
child checks the same file custody independently and reads into its private
constructor. Values stay in the Root and the constructor. The child exits if
a watched source changes. A later start can bind a newly captured source to the
same compiled generation.

Noncredential scalar configuration retains its separate private-file route and selected explicit defaults. PostgreSQL connections retain the existing selected private dependency and restricted runtime role. Kubernetes compilation retains the existing Secret mount projection. No Secret coordinate infers a native path, credential value, provider lifecycle or permission grant.

Captured web artifacts cannot be credited with newly emitted native credential reads. A credential required by a captured host with no matching emission footprint refuses; rebuild/qualify through the supported owning path rather than patching captured bytes. The source fixture qualifies a neutral remote reader with accessToken, scalar configuration/defaults and a primary database dependency. It does not establish live consumer endpoint/token/grants, real SQL or original application Ready/restart.

The redactor registers the original UTF-8 text, its BOM-stripped and trimmed forms, and each nonblank line in those forms. Hydration still receives the original bytes; redaction does not normalize provider inputs. Values remain in the private map for the Root lifetime. Short line values may over-redact logs. Arbitrary encodings, remote echoes, heap/core dumps and transformed values beyond these exact forms are not covered. For credentials read through a runtime-secret capability, use that capability’s rotation operation during a live lifetime.

Whitespace-only credential contents refuse before child spawn. Whitespace-only derived forms are not registered, preserving ordinary spaces and tabs in logs. Nonblank short values remain protected; no entropy or minimum-length rule silently discards a credential. Hydration bytes are unchanged.
