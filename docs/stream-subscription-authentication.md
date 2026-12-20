# Stream subscription authentication failures

Public replay and subscription setup return HTTP401 with `authentication_failed`
when the identity provider raises `ApplicationAuthenticationRejectedError` for
missing, invalid or expired authentication. The rejection is recorded through the
existing admission observation boundary, and no replay source is opened.

This is distinct from an authenticated caller denied subscription authority (403)
and a malformed cursor/request (400). The change does not weaken provider admission,
subscription policy, replay filtering or cursor scope. It corrects the previous
400 classification of the typed authentication rejection. Rebuild installed
packages and generated workloads to adopt the status correction; retained stream
history, cursor formats and credentials are unchanged.
