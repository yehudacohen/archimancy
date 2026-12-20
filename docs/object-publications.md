# Same-origin object publications

Set `publication` on `application.objectStore` to a native query on a generated
internal gateway. The query takes `{ publicationId }` and returns `null` or an
`ApplicationObjectPublicationGrant` with the exact object key, size, media type,
SHA-256, publication ID, revision and cache audience. The lookup uses the normal
query admission. Mark it anonymous only when it may resolve public grants. Return
an active grant only after checking current application authorization for that
request. There is no browser-facing JSON route for the grant.

The app host serves `GET` and `HEAD` at
`/__archimancy/v1/objects/{store}/publications/{publicationId}`. The store must be
immutable, backed by S3-compatible storage, and have signed downloads disabled.
The host checks the store's byte and media limits and verifies the exact stored
body. It reads the grant again before responding. Changing or withdrawing the
grant makes the old publication unavailable even with a matching ETag.

Public responses require revalidation on every use. Private responses require
an authenticated principal and use `private, no-store`. Applications own grant
state, the scope of withdrawal, and cleanup of any derived representations.
